import { ICON_SMALL } from '../constants.js';
import { duration, revealInvisible } from '../lib/format.js';
import { fileChipLabel, imageChipLabel } from '../lib/attachment-types.js';
import { splitWritten } from '../lib/markdown-written.js';
import { stillRunningLabel } from '../lib/tasks.js';
import { highlighted } from './code.js';
import { iconButton } from './buttons.js';
import { copyButton } from './copy-button.js';
import { make, setChildren } from './dom.js';
import { icon } from './icons.js';
import { renderMd } from './md.js';
import { KEYS, withShortcut } from './platform.js';
import { renderToolCard, statusClass } from './tool-card.js';

/** @typedef {import('../lib/transcript.js').Item} Item */
/** @typedef {import('../lib/transcript.js').ShellItem} ShellItem */
/** @typedef {import('../lib/transcript.js').TextItem} TextItem */
/** @typedef {import('../lib/transcript.js').ShellResult} ShellResult */
/** @typedef {{cwd: string, live: boolean, items: Record<string, Item>, liveTasks: ReadonlySet<string>, waiting: ReadonlyMap<string, boolean>, sendNow: (uuid: string) => Promise<boolean>, openImage: (uuid: string, index: number, label: string) => void, fork: ((uuid: string) => Promise<void>) | null, writeShellCommand: (command: string) => void}} RenderContext */

/**
 * @param {string} text
 * @returns {(string|HTMLElement)[]}
 */
function asWritten(text) {
  return splitWritten(text).map((part) => {
    switch (part.kind) {
      case 'text':
        return part.value;
      case 'link':
        return make(
          'a',
          { href: part.href, target: '_blank', rel: 'noopener noreferrer' },
          revealInvisible(part.href),
        );
      case 'code':
        return make('code', null, revealInvisible(part.value));
      case 'block':
        return make(
          'pre',
          { class: 'bubble-code' },
          make('code', null, highlighted(part.text, part.lang)),
        );
    }
  });
}

/**
 * @param {ShellResult} result
 * @returns {{failed: boolean, labels: string[]}}
 */
function shellOutcome(result) {
  const labels = [];
  let failed = true;
  if (result.cancelled) {
    labels.push('Cancelled');
  } else if (result.timedOut) {
    labels.push(`Timed out after ${duration(result.durationMs)}`);
  } else if (result.exitCode !== null && result.exitCode !== 0) {
    labels.push(`Exit code ${result.exitCode}`);
  } else if (result.signal !== null) {
    labels.push(`Ended by ${result.signal}`);
  } else {
    failed = false;
    if (result.durationMs > 0) {
      labels.push(duration(result.durationMs));
    }
  }
  if (result.truncated) {
    labels.push('Output truncated');
  }
  if (result.stdout === '' && result.stderr === '' && !result.cancelled) {
    labels.push('No output');
  }
  return { failed, labels };
}

/**
 * A command the user ran, shown as what they did rather than as a tool of Claude's.
 * @param {ShellItem} item
 * @param {boolean} live whether a result can still come
 * @returns {Node}
 */
function renderShell(item, live) {
  const { result } = item;
  /** @type {import('./dom.js').Child} */
  let footer;
  if (result === null) {
    footer = live
      ? make(
          'div',
          { class: 'shell-meta' },
          make('span', { class: statusClass('running') }, icon('spinner', ICON_SMALL)),
          'Queued or running',
        )
      : make('div', { class: 'shell-meta' }, 'No result recorded');
  } else {
    const { failed, labels } = shellOutcome(result);
    footer = make(
      'div',
      { class: 'shell-meta' },
      make(
        'span',
        { class: statusClass(failed ? 'error' : 'done') },
        icon(failed ? 'x' : 'check', ICON_SMALL),
      ),
      labels.join(' · '),
    );
  }
  return make(
    'div',
    { class: 'msg msg-shell' },
    make(
      'div',
      { class: 'shell-card', 'aria-label': 'Shell command' },
      make(
        'div',
        { class: 'shell-command' },
        make('span', { class: 'shell-prompt', 'aria-hidden': 'true' }, '!'),
        make('code', null, highlighted(item.command, 'bash')),
      ),
      result !== null && result.stdout !== ''
        ? make('pre', { class: 'shell-output' }, result.stdout)
        : null,
      result !== null && result.stderr !== ''
        ? make('pre', { class: 'shell-output shell-stderr' }, result.stderr)
        : null,
      footer,
    ),
  );
}

/**
 * Shown until the agent reads the message, which the next session summary tells.
 * @param {string} uuid
 * @param {boolean} canSendNow
 * @param {(uuid: string) => Promise<boolean>} sendNow
 * @returns {HTMLElement}
 */
function queuedMeta(uuid, canSendNow, sendNow) {
  if (!canSendNow) {
    return make('div', { class: 'queued-meta' }, 'Queued');
  }
  const button = /** @type {HTMLButtonElement} */ (
    make(
      'button',
      {
        type: 'button',
        class: 'link-button',
        ...withShortcut(
          'Send now, with every queued message, without waiting for the agent to finish',
          KEYS.sendNow,
        ),
      },
      'Send now',
    )
  );
  button.addEventListener('click', async () => {
    button.disabled = true;
    // The agent can take seconds to put its work aside, so a request it took is not offered again
    button.disabled = await sendNow(uuid);
  });
  return make('div', { class: 'queued-meta' }, 'Queued', button);
}

/**
 * Copy for every settled answer; fork only for one of the main conversation that the transcript
 * already holds, which is the point the copy is cut at.
 * @param {TextItem} item
 * @param {((uuid: string) => Promise<void>) | null} fork null when the session cannot be forked
 * @returns {HTMLElement}
 */
function answerActions(item, fork) {
  const copy = copyButton(item.text, 'Copy as Markdown');
  const { uuid } = item;
  if (fork === null || uuid === null || item.parentToolUseId !== null) {
    return make('div', { class: 'msg-actions' }, copy);
  }
  const forkButton = iconButton({
    icon: 'branch',
    size: ICON_SMALL,
    label: 'Fork from here',
    className: 'small',
  });
  forkButton.addEventListener('click', async () => {
    forkButton.disabled = true;
    await fork(uuid);
    forkButton.disabled = false;
  });
  return make('div', { class: 'msg-actions' }, forkButton, copy);
}

/**
 * @param {Item} item
 * @param {RenderContext} ctx
 * @param {number} background
 * @param {Node|null} previous
 * @returns {Node}
 */
export function renderItem(item, ctx, background, previous) {
  switch (item.kind) {
    case 'user': {
      const canSendNow = ctx.waiting.get(item.uuid);
      return make(
        'div',
        { class: 'msg msg-user' },
        make(
          'div',
          { class: 'bubble' },
          item.images.length + item.files.length > 0
            ? make(
                'ul',
                { class: 'bubble-attachments', 'aria-label': 'Attachments' },
                item.images.map((image, index) =>
                  make(
                    'li',
                    null,
                    make(
                      'button',
                      {
                        type: 'button',
                        class: 'attachment-chip',
                        title: 'Show the image',
                        on: {
                          click: () => ctx.openImage(item.uuid, index, imageChipLabel(image)),
                        },
                      },
                      imageChipLabel(image),
                    ),
                  ),
                ),
                item.files.map((file) =>
                  make('li', null, make('span', { class: 'attachment-chip' }, fileChipLabel(file))),
                ),
              )
            : null,
          item.text === '' ? null : make('div', { class: 'bubble-text' }, asWritten(item.text)),
        ),
        canSendNow === undefined ? null : queuedMeta(item.uuid, canSendNow, ctx.sendNow),
      );
    }
    case 'text': {
      const className = `msg msg-assistant${item.streaming ? ' streaming' : ''}`;
      const copy = item.streaming ? null : answerActions(item, ctx.fork);
      // The same element across redraws keeps the height the browser measured, where a fresh one
      // would get a frame at the content-visibility estimate
      if (previous instanceof HTMLElement && previous.classList.contains('msg-assistant')) {
        previous.className = className;
        const body = renderMd(item.text, previous.firstChild, ctx.writeShellCommand);
        if (body === previous.firstChild) {
          previous.querySelector('.msg-actions')?.remove();
          if (copy !== null) {
            previous.appendChild(copy);
          }
        } else {
          setChildren(previous, body, copy);
        }
        return previous;
      }
      return make(
        'div',
        { class: className },
        renderMd(item.text, null, ctx.writeShellCommand),
        copy,
      );
    }
    case 'thinking':
      return make(
        'details',
        { class: 'thinking' },
        make('summary', null, 'Thinking'),
        make('pre', null, item.text),
      );
    case 'tool':
      return renderToolCard(item, ctx, previous);
    case 'notice':
      return make('div', { class: `notice notice-${item.level}` }, item.text);
    case 'turn': {
      let label = `Done in ${duration(item.durationMs)}`;
      if (item.subtype === 'interrupted') {
        label = 'Interrupted';
      } else if (!item.ok) {
        label = `Error: ${item.errors.length > 0 ? item.errors.join('; ') : item.subtype}`;
      }
      return make(
        'div',
        { class: `turn-meta${item.ok ? '' : ' turn-error'}` },
        label,
        background > 0
          ? make('span', { class: 'turn-background' }, stillRunningLabel(background))
          : null,
      );
    }
    case 'shell':
      return renderShell(item, ctx.live);
  }
}
