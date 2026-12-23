import { diffLines, diffStats, fromStructuredPatch, toHunks } from '../lib/diff.js';
import { revealInvisible } from '../lib/format.js';
import { languageOfPath } from '../lib/highlight.js';
import { describeTool } from '../lib/tool-summary.js';
import { TOOL_STATUS_TONES, withTone } from '../lib/tones.js';
import { COLLAPSED_RESULT_LINES, ICON_SMALL } from '../constants.js';
import { highlighted } from './code.js';
import { isRowCapped, renderDiff } from './diff-view.js';
import { make } from './dom.js';
import { icon } from './icons.js';
import { renderMd } from './md.js';

/** @typedef {import('../lib/transcript.js').ToolItem} ToolItem */
/** @typedef {import('../lib/transcript.js').Item} Item */
/** @typedef {import('../lib/tool-summary.js').ToolDetail} ToolDetail */
/** @typedef {import('../lib/tool-summary.js').ToolDescription} ToolDescription */
/** @typedef {import('../lib/tool-summary.js').ToolFlag} ToolFlag */
/** @typedef {import('../lib/diff.js').HunkSet} HunkSet */
/** @typedef {import('../../../protocol.js').PatchHunk} PatchHunk */
/** @typedef {ReturnType<typeof diffsFor>} Diffs */
/** @typedef {import('./transcript-items.js').RenderContext} RenderContext */

/** @type {WeakMap<Node, {expanded: boolean}>} */
const cardStates = new WeakMap();
/** @type {WeakMap<Node, {item: ToolItem, cwd: string, children: Item[]}>} */
const renderedCards = new WeakMap();
/** Fields that change a card without changing what its body shows. */
const LIVE_FIELDS = new Set(['rev', 'progressSeconds', 'requestId', 'decision', 'scope']);
// A child line shows the status that an approval changes, so only its progress is left out
const CHILD_LIVE_FIELDS = new Set(['rev', 'progressSeconds']);
/** @type {WeakMap<object, {patch: PatchHunk[]|null|undefined, diffs: Diffs}>} */
const diffCache = new WeakMap();
/** @type {ReadonlySet<string>} */
const NO_TASKS = new Set();

/**
 * @param {ToolItem} item
 * @param {ReadonlySet<string>} liveTasks ids of the session's background tasks still running
 * @returns {boolean}
 */
export function inBackground(item, liveTasks) {
  const taskId = item.result?.backgroundTaskId;
  return typeof taskId === 'string' && liveTasks.has(taskId);
}

/**
 * @param {ToolItem} item
 * @param {ReadonlySet<string>} liveTasks
 * @returns {'running'|'awaiting'|'background'|'done'|'error'|'denied'}
 */
function toolStatus(item, liveTasks) {
  if (item.decision === 'deny' || item.decision === 'cancelled') {
    return 'denied';
  }
  if (item.result) {
    if (item.result.isError) {
      return 'error';
    }
    return inBackground(item, liveTasks) ? 'background' : 'done';
  }
  return item.requestId !== null && item.decision === null ? 'awaiting' : 'running';
}

/**
 * @param {keyof typeof TOOL_STATUS_TONES} status
 * @returns {string}
 */
export function statusClass(status) {
  return withTone(`tool-status status-${status}`, TOOL_STATUS_TONES[status]);
}

const STATUS_ICONS = {
  running: 'spinner',
  awaiting: 'clock',
  background: 'ring',
  done: 'check',
  error: 'x',
  denied: 'ban',
};

/**
 * @param {PatchHunk[]|null|undefined} patch
 * @param {Extract<ToolDetail, {kind: 'diff'}>} detail
 * @returns {{sets: {set: HunkSet, approximate: boolean}[], stats: {added: number, removed: number}}}
 */
function diffsFor(patch, detail) {
  if (patch && patch.length > 0) {
    const set = fromStructuredPatch(patch);
    return {
      sets: [{ set, approximate: false }],
      stats: diffStats(set.hunks.flatMap((hunk) => hunk.rows)),
    };
  }
  let added = 0;
  let removed = 0;
  const sets = detail.edits.map((edit) => {
    const { rows, approximate } = diffLines(edit.before, edit.after);
    const stats = diffStats(rows);
    added += stats.added;
    removed += stats.removed;
    return { set: toHunks(rows), approximate };
  });
  return { sets, stats: { added, removed } };
}

/**
 * @param {string} text
 * @param {{expanded: boolean}} state kept by the card, so a re-render does not collapse what the reader opened
 * @returns {HTMLElement}
 */
function resultView(text, state) {
  const lines = text.split('\n');
  const collapsible = lines.length > COLLAPSED_RESULT_LINES && !state.expanded;
  const pre = make(
    'pre',
    { class: 'tool-result' },
    make('code', null, collapsible ? lines.slice(0, COLLAPSED_RESULT_LINES).join('\n') : text),
  );
  if (!collapsible) {
    return pre;
  }
  const more = make(
    'button',
    { type: 'button', class: 'link-button' },
    `Show all ${lines.length} lines`,
  );
  more.addEventListener('click', () => {
    state.expanded = true;
    pre.replaceChildren(make('code', null, text));
    more.remove();
  });
  return make('div', null, pre, more);
}

/**
 * Diffs depend on the tool input and the patch only, so a card that is rebuilt for another reason reuses them.
 * @param {ToolItem} item
 * @param {Extract<ToolDetail, {kind: 'diff'}>} detail
 * @returns {Diffs}
 */
function cachedDiffs(item, detail) {
  const patch = item.result?.patch;
  const known = diffCache.get(item.input);
  if (known && known.patch === patch) {
    return known.diffs;
  }
  const diffs = diffsFor(patch, detail);
  diffCache.set(item.input, { patch, diffs });
  return diffs;
}

/**
 * @param {ToolDescription} description
 * @param {PatchHunk[]|null|undefined} patch
 * @returns {{nodes: Node[], complete: boolean, stats: {added: number, removed: number}|null}} complete is false when the view hides part of the input
 */
export function detailView(description, patch) {
  const diffs = description.detail.kind === 'diff' ? diffsFor(patch, description.detail) : null;
  return {
    nodes: detailParts(description, diffs),
    stats: diffs?.stats ?? null,
    complete: diffs === null || !diffs.sets.some(({ set }) => isRowCapped(set)),
  };
}

/**
 * @param {ToolDescription} description
 * @param {Diffs|null} diffs
 * @returns {Node[]}
 */
function detailParts({ detail, extras }, diffs) {
  const nodes = detailNodes(detail, diffs);
  if (extras.length > 0) {
    nodes.push(keyValueView(extras, 'kv kv-extras'));
  }
  return nodes;
}

/**
 * @param {[string, string][]} pairs
 * @param {string} [className]
 * @returns {HTMLElement}
 */
function keyValueView(pairs, className = 'kv') {
  return make(
    'div',
    { class: className },
    pairs.map(([key, value]) =>
      make(
        'div',
        { class: 'kv-row' },
        make('span', { class: 'kv-key' }, key),
        make('code', null, revealInvisible(value)),
      ),
    ),
  );
}

/**
 * @param {ToolFlag[]} flags
 * @returns {HTMLElement[]}
 */
export function flagViews(flags) {
  return flags.map((flag) =>
    make('span', { class: `badge ${flag.danger ? 'tone-danger' : 'tone-warn'}` }, flag.text),
  );
}

/**
 * @param {ToolDetail} detail
 * @param {Diffs|null} diffs
 * @returns {Node[]}
 */
function detailNodes(detail, diffs) {
  switch (detail.kind) {
    case 'command':
      return [
        make(
          'pre',
          { class: 'tool-command' },
          make('code', null, highlighted(detail.command, 'bash')),
        ),
        detail.description ? make('p', { class: 'muted' }, detail.description) : null,
      ].filter((node) => node !== null);
    case 'code':
      return [
        make(
          'pre',
          { class: 'tool-command' },
          make('code', null, highlighted(detail.code, detail.lang)),
        ),
      ];
    case 'path':
      return [make('code', { class: 'tool-path' }, revealInvisible(detail.path))];
    case 'diff':
      return (diffs?.sets ?? []).map(({ set, approximate }) =>
        renderDiff(set, { approximate, lang: languageOfPath(detail.path) }),
      );
    case 'pairs':
      return [keyValueView(detail.pairs)];
    case 'markdown':
      return [renderMd(detail.text)];
    case 'question':
      return [
        make(
          'ul',
          null,
          detail.questions.map((question) => make('li', null, question)),
        ),
      ];
    case 'json':
      return [
        make(
          'pre',
          { class: 'tool-command' },
          make('code', null, highlighted(detail.text, 'json')),
        ),
      ];
  }
}

/**
 * @param {Record<string, unknown>} left
 * @param {Record<string, unknown>} right
 * @param {Set<string>} skipped
 * @returns {boolean}
 */
function sameFields(left, right, skipped) {
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  for (const key of keys) {
    if (skipped.has(key)) {
      continue;
    }
    const one = left[key];
    const two = right[key];
    const equal =
      Array.isArray(one) && Array.isArray(two)
        ? one.length === two.length && one.every((entry, index) => entry === two[index])
        : one === two;
    if (!equal) {
      return false;
    }
  }
  return true;
}

/**
 * Shows the status and the elapsed time of a card on the node it already has, so what the reader
 * selected, scrolled or focused in it stays.
 * @param {HTMLDetailsElement} node
 * @param {ToolItem} item
 * @param {ReturnType<typeof toolStatus>} status
 */
function refreshLive(node, item, status) {
  node.className = `tool-card tool-${status}`;
  const summary = /** @type {HTMLElement} */ (node.firstChild);
  const badge = /** @type {HTMLElement} */ (summary.firstChild);
  const className = statusClass(status);
  if (badge.className !== className) {
    badge.className = className;
    badge.replaceChildren(icon(STATUS_ICONS[status]));
  }
  const elapsed = summary.querySelector('.tool-elapsed');
  if (status !== 'running' || item.progressSeconds === null) {
    elapsed?.remove();
    return;
  }
  const label = `${Math.round(item.progressSeconds)}s`;
  if (elapsed === null) {
    summary.appendChild(make('span', { class: 'tool-elapsed' }, label));
  } else if (elapsed.textContent !== label) {
    elapsed.textContent = label;
  }
}

/**
 * The body is built when the card is first opened: a long session holds hundreds of cards, most never opened.
 * @param {ToolItem} item
 * @param {Pick<RenderContext, 'cwd'|'items'|'liveTasks'>} ctx
 * @param {Node|null} previous
 * @returns {HTMLDetailsElement}
 */
export function renderToolCard(item, ctx, previous) {
  const status = toolStatus(item, ctx.liveTasks);
  const children = item.children
    .map((key) => ctx.items[key])
    .filter((child) => child !== undefined);
  const shown = previous === null ? undefined : renderedCards.get(previous);
  if (
    previous !== null &&
    shown !== undefined &&
    shown.cwd === ctx.cwd &&
    sameFields(shown.item, item, LIVE_FIELDS) &&
    shown.children.length === children.length &&
    shown.children.every((child, index) => sameFields(child, children[index], CHILD_LIVE_FIELDS))
  ) {
    refreshLive(/** @type {HTMLDetailsElement} */ (previous), item, status);
    renderedCards.set(previous, { item, cwd: ctx.cwd, children });
    return /** @type {HTMLDetailsElement} */ (previous);
  }
  const description = describeTool(item.name, item.input, ctx.cwd);
  const diffs = description.detail.kind === 'diff' ? cachedDiffs(item, description.detail) : null;
  const stats = diffs?.stats ?? null;
  const state = (previous && cardStates.get(previous)) ?? { expanded: false };

  const summary = make(
    'summary',
    null,
    make('span', { class: statusClass(status) }, icon(STATUS_ICONS[status])),
    make('span', { class: 'tool-label' }, description.label),
    make('span', { class: 'tool-summary' }, revealInvisible(description.summary)),
    flagViews(description.flags),
    stats && stats.added + stats.removed > 0
      ? make(
          'span',
          { class: 'tool-stats' },
          make('span', { class: 'stat-add' }, `+${stats.added}`),
          ' ',
          make('span', { class: 'stat-del' }, `−${stats.removed}`),
        )
      : null,
    status === 'running' && item.progressSeconds !== null
      ? make('span', { class: 'tool-elapsed' }, `${Math.round(item.progressSeconds)}s`)
      : null,
  );

  const body = make('div', { class: 'tool-body' });
  let built = false;
  function build() {
    if (built) {
      return;
    }
    built = true;
    body.append(...flagViews(description.flags), ...detailParts(description, diffs));
    if (item.truncated) {
      body.appendChild(make('span', { class: 'badge tone-danger' }, 'input truncated by server'));
    }
    if (item.result) {
      body.appendChild(resultView(item.result.text, state));
      if (item.result.truncated) {
        body.appendChild(make('span', { class: 'badge' }, 'truncated by server'));
      }
    }
    if (children.length > 0) {
      body.appendChild(
        make(
          'ul',
          { class: 'tool-children' },
          children.map((child) => childLine(child, ctx)),
        ),
      );
    }
  }

  const wasOpen = /** @type {HTMLDetailsElement|null} */ (previous)?.open === true;
  const node = /** @type {HTMLDetailsElement} */ (
    make(
      'details',
      { class: `tool-card tool-${status}`, 'data-key': item.key, open: wasOpen },
      summary,
      body,
    )
  );
  node.addEventListener('toggle', () => {
    if (node.open) {
      build();
    }
  });
  if (wasOpen) {
    build();
  }
  cardStates.set(node, state);
  renderedCards.set(node, { item, cwd: ctx.cwd, children });
  return node;
}

/**
 * @param {Item} child
 * @param {{cwd: string}} ctx
 * @returns {HTMLElement}
 */
function childLine(child, ctx) {
  if (child.kind === 'tool') {
    const description = describeTool(child.name, child.input, ctx.cwd);
    // A child line is redrawn only when the fields of a child change, so it cannot follow the
    // live task list
    const status = toolStatus(child, NO_TASKS);
    return make(
      'li',
      null,
      make('span', { class: statusClass(status) }, icon(STATUS_ICONS[status], ICON_SMALL)),
      make('span', { class: 'tool-label' }, description.label),
      make('span', { class: 'tool-summary' }, revealInvisible(description.summary)),
    );
  }
  const text = 'text' in child ? child.text.split('\n')[0] : '';
  return make('li', { class: 'muted' }, text);
}
