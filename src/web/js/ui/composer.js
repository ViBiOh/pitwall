import { COMPOSER_MAX_HEIGHT_RATIO, ICON_LARGE, ICON_MEDIUM, ICON_SMALL } from '../constants.js';
import { createAttachments } from '../lib/attachments.js';
import {
  commandQuery,
  completeCommand,
  matchCommands,
  shellCommandOf,
  steerMenu,
} from '../lib/commands.js';
import { promptHistory, recallFromKey } from '../lib/recall.js';
import {
  agentLabel,
  isBusy,
  openOverlays,
  openSummary,
  shownTranscript,
} from '../lib/selectors.js';
import { createAttachmentTray } from './attachment-tray.js';
import { iconButton } from './buttons.js';
import { createCommandMenu } from './command-menu.js';
import { make, setCss } from './dom.js';
import { icon } from './icons.js';
import { KEYS, withShortcut } from './platform.js';
import { identifyImages, readAttachment } from './attachment-files.js';
import { installAttachmentInput } from './attachment-input.js';

/** @typedef {import('../lib/state.js').AppState} AppState */
/** @typedef {import('../../../protocol.js').Attachment} Attachment */
/** @typedef {import('../../../protocol.js').Skill} Skill */
/** @typedef {import('../lib/transcript.js').Transcript} Transcript */

const FAILED_NOTICE = 'This session failed. Resume it to continue.';

/**
 * @param {boolean} failed
 * @param {boolean} isHistory
 * @param {string} agent what the UI calls the agent of the session
 * @returns {string}
 */
function placeholderOf(failed, isHistory, agent) {
  if (failed) {
    return FAILED_NOTICE;
  }
  return isHistory ? 'Continue this session…' : `Message ${agent}…`;
}

/**
 * @param {object} deps
 * @param {(key: string, text: string) => void} deps.onDraft
 * @param {(text: string, attachments: Attachment[], options: {shell: boolean, now: boolean, target: string}) => Promise<boolean>} deps.onSend shell: text is a command to run on the host, without its `!`; now: the running turn gives way to the message; target: the draft key the message was written in
 * @param {() => void} deps.onInterrupt
 * @param {(message: string) => void} deps.onNotice
 * @param {(sessionId: string) => Promise<import('../lib/attempt.js').Answer<Skill[]>>} deps.loadSkills the skills land in the store; a failure says why they could not be read
 */
export function createComposer({ onDraft, onSend, onInterrupt, onNotice, loadSkills }) {
  // The text each draft held when the composer left it, to tell a sent draft from one edited since
  /** @type {Map<string, string>} */
  const leftDrafts = new Map();
  const attachments = createAttachments({
    createUrl: (/** @type {File} */ file) => URL.createObjectURL(file),
    revokeUrl: (url) => URL.revokeObjectURL(url),
  });
  const warning = make('p', { class: 'composer-warning tone-warn', role: 'status', hidden: true });
  const tray = createAttachmentTray({ onRemove: removeAttachment });
  const textarea = /** @type {HTMLTextAreaElement} */ (
    make('textarea', {
      rows: 1,
      class: 'composer-input',
      'aria-label': 'Message',
      spellcheck: true,
      autocomplete: 'off',
    })
  );
  const picker = /** @type {HTMLInputElement} */ (
    make('input', {
      type: 'file',
      multiple: true,
      hidden: true,
      tabindex: -1,
    })
  );
  const attach = iconButton({
    icon: 'paperclip',
    label: 'Attach images or files',
    tooltip: 'Attach images or files (or paste or drop them)',
  });
  const stop = make(
    'button',
    {
      type: 'button',
      class: 'secondary',
      hidden: true,
      'aria-label': 'Stop',
      ...withShortcut('Stop', KEYS.escape),
    },
    icon('stop', ICON_SMALL),
    'Stop',
  );
  const send = /** @type {HTMLButtonElement} */ (
    make(
      'button',
      {
        type: 'submit',
        class: 'primary',
        'aria-label': 'Send',
        ...withShortcut('Send', KEYS.send),
      },
      icon('send', ICON_MEDIUM),
    )
  );
  const shellBadge = make(
    'span',
    {
      class: 'shell-badge',
      hidden: true,
      title: 'Runs on the host as you, without asking, and the agent answers its output',
    },
    icon('terminal', ICON_SMALL),
    'Shell command',
  );
  const menu = createCommandMenu({ input: textarea, onPick: pickCommand });
  const box = make(
    'div',
    { class: 'composer-box' },
    menu.el,
    tray.el,
    shellBadge,
    make(
      'div',
      { class: 'composer-line' },
      make('div', { class: 'composer-tools' }, attach, picker),
      textarea,
      make('div', { class: 'composer-tools' }, stop, send),
    ),
    make(
      'div',
      { class: 'drop-hint', 'aria-hidden': 'true' },
      icon('paperclip', ICON_LARGE),
      'Drop images or files to attach',
    ),
  );
  const form = make('form', { class: 'composer' }, warning, box);

  let draftKey = '';
  /** @type {import('../lib/attachment-types.js').AttachmentLimits|null} */
  let limits = null;
  /** @type {Set<string>} */
  let liveSessions = new Set();
  let sending = false;
  let attachable = false;
  let composedRecently = false;
  let wantsFocus = false;
  let warned = false;
  /** @type {Skill[]|undefined} */
  let skills;
  let commandsLive = false;
  /** @type {string|null} the text the command list was dismissed on */
  let dismissed = null;
  /** @type {Set<string>} sessions whose skills are being read; the store keeps what was read, and drops it when the server restarts, which asks again */
  const requested = new Set();
  /** @type {Map<string, string>} */
  const skillProblems = new Map();
  /** @type {Transcript|null} */
  let transcript = null;
  /** @type {{history: string[], position: number}|null} the prompts being stepped through, null while the box holds what was typed */
  let recall = null;

  // The box keeps its height while the text area collapses to be measured: else the transcript
  // above grows for that moment and its scroll position is clamped
  function autosize() {
    setCss(box, 'min-height', `${box.getBoundingClientRect().height}px`);
    setCss(textarea, 'height', 'auto');
    const max = Math.round(window.innerHeight * COMPOSER_MAX_HEIGHT_RATIO);
    setCss(textarea, 'height', `${Math.min(textarea.scrollHeight, max)}px`);
    setCss(box, 'min-height', '');
  }

  async function requestSkills() {
    const key = draftKey;
    if (requested.has(key)) {
      return;
    }
    requested.add(key);
    const loaded = await loadSkills(key).finally(() => requested.delete(key));
    if (!loaded.ok) {
      skillProblems.set(key, loaded.message);
      if (key === draftKey) {
        syncCommands();
      }
    }
  }

  function syncCommands() {
    const query = commandsLive ? commandQuery(textarea.value, textarea.selectionStart) : null;
    if (query === null || textarea.value === dismissed) {
      // Typing the slash again retries a list that could not be read
      skillProblems.delete(draftKey);
      menu.hide();
      return;
    }
    if (skills === undefined) {
      const problem = skillProblems.get(draftKey);
      menu.say(problem ?? 'Loading skills…');
      if (problem === undefined) {
        void requestSkills();
      }
      return;
    }
    const matches = matchCommands(skills, query);
    if (matches.length > 0) {
      menu.show(matches);
    } else {
      menu.say(skills.length === 0 ? 'No skills in this session.' : 'No skill matches.');
    }
  }

  /**
   * @param {string} text
   * @param {number} caret
   */
  function replaceText(text, caret) {
    textarea.value = text;
    textarea.setSelectionRange(caret, caret);
    autosize();
    syncSend();
    onDraft(draftKey, text);
  }

  /** @param {string} name */
  function pickCommand(name) {
    const { text, caret } = completeCommand(textarea.value, name);
    menu.hide();
    replaceText(text, caret);
    textarea.focus();
  }

  /** @param {KeyboardEvent} event */
  function steerCommands(event) {
    if (!menu.isOpen()) {
      return;
    }
    const intent = steerMenu(event, menu.current());
    if (intent === null) {
      return;
    }
    event.preventDefault();
    if (intent.type === 'move') {
      menu.move(intent.step);
      return;
    }
    // The page would otherwise take Escape to stop the turn and Enter to send
    event.stopPropagation();
    if (intent.type === 'dismiss') {
      dismissed = textarea.value;
      menu.hide();
      return;
    }
    pickCommand(intent.name);
  }

  /** @param {KeyboardEvent} event */
  function recallPrompt(event) {
    const result = recallFromKey(event, textarea, recall, () => promptHistory(transcript));
    if (result === null) {
      return;
    }
    event.preventDefault();
    recall = result.recall;
    replaceText(result.text, result.text.length);
  }

  /** @param {AppState} state */
  function dropGoneSessions(state) {
    const current = new Set(state.sessions.map((session) => session.id));
    for (const sessionId of liveSessions) {
      if (!current.has(sessionId)) {
        attachments.clear(sessionId);
        if (sessionId === draftKey) {
          tray.update(attachments.list(draftKey));
        }
      }
    }
    liveSessions = current;
  }

  /** @param {AppState} state */
  function syncLimits(state) {
    limits = state.info?.limits ?? null;
    if (limits !== null) {
      picker.setAttribute(
        'accept',
        [...limits.imageMediaTypes, ...limits.fileExtensions].join(','),
      );
    }
  }

  const isBlank = () => textarea.value.trim() === '' && attachments.list(draftKey).length === 0;

  function syncSend() {
    const command = shellCommandOf(textarea.value);
    const shell = command !== null;
    const empty = shell ? command === '' : isBlank();
    send.disabled = textarea.disabled || sending || empty;
    shellBadge.hidden = !shell;
    box.toggleAttribute('data-shell', shell);
  }

  function syncAttachments() {
    tray.update(attachments.list(draftKey));
    syncSend();
  }

  /** @param {string} key */
  function removeAttachment(key) {
    attachments.remove(draftKey, [key]);
    syncAttachments();
    textarea.focus();
  }

  /** @param {File[]} files */
  async function addFiles(files) {
    const target = draftKey;
    const active = limits;
    if (active === null) {
      return;
    }
    const { added, problem } = attachments.add(target, await identifyImages(files), active);
    if (problem !== null) {
      onNotice(problem);
    }
    if (added > 0 && target === draftKey) {
      syncAttachments();
    }
  }

  /**
   * @param {{file: File}[]} queued
   * @returns {Promise<Attachment[]|null>}
   */
  async function encode(queued) {
    const active = limits;
    if (active === null) {
      return null;
    }
    try {
      return await Promise.all(queued.map((item) => readAttachment(item.file, active)));
    } catch {
      onNotice('Could not read an attached file');
      return null;
    }
  }

  /** @param {{now?: boolean}} [options] now: the running turn gives way to the message */
  async function submit({ now = false } = {}) {
    const typed = textarea.value.trim();
    const command = shellCommandOf(textarea.value);
    const text = command ?? typed;
    const queued = attachments.list(draftKey);
    if (
      (text === '' && (command !== null || queued.length === 0)) ||
      textarea.disabled ||
      sending
    ) {
      return;
    }
    if (command !== null && queued.length > 0) {
      onNotice('A shell command cannot carry attachments: remove them, or the !');
      return;
    }
    sending = true;
    form.setAttribute('aria-busy', 'true');
    send.disabled = true;
    const sentKey = draftKey;
    const encoded = await encode(queued);
    const sent =
      encoded !== null &&
      (await onSend(text, encoded, { shell: command !== null, now, target: sentKey }));
    sending = false;
    form.removeAttribute('aria-busy');
    if (sent) {
      attachments.remove(
        sentKey,
        queued.map((item) => item.key),
      );
      if (sentKey !== draftKey) {
        if ((leftDrafts.get(sentKey) ?? '').trim() === typed) {
          leftDrafts.delete(sentKey);
          onDraft(sentKey, '');
        }
      } else if (textarea.value.trim() === typed) {
        recall = null;
        textarea.value = '';
        onDraft(draftKey, '');
        autosize();
      }
    }
    syncAttachments();
  }

  installAttachmentInput({
    textarea,
    canAttach: () => attachable,
    fileExtensions: () => limits?.fileExtensions ?? [],
    onFiles(files) {
      addFiles(files);
      textarea.focus();
    },
    onDropping: (active) => box.toggleAttribute('data-dropping', active),
  });

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    submit();
  });
  textarea.addEventListener('input', () => {
    recall = null;
    autosize();
    syncSend();
    onDraft(draftKey, textarea.value);
    syncCommands();
  });
  textarea.addEventListener('keydown', steerCommands);
  textarea.addEventListener('keydown', recallPrompt);
  textarea.addEventListener('keyup', (event) => {
    if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
      syncCommands();
    }
  });
  textarea.addEventListener('click', () => syncCommands());
  textarea.addEventListener('blur', () => menu.hide());
  textarea.addEventListener('compositionend', () => {
    composedRecently = true;
    setTimeout(() => {
      composedRecently = false;
    }, 0);
  });
  attach.addEventListener('click', () => picker.click());
  picker.addEventListener('change', () => {
    addFiles(Array.from(picker.files ?? []));
    picker.value = '';
  });
  stop.addEventListener('click', () => onInterrupt());

  return {
    el: form,
    submit,
    focus: () => textarea.focus(),
    focusWhenReady() {
      wantsFocus = true;
    },
    justComposed: () => composedRecently,
    isFocused: () => document.activeElement === textarea,
    isEmpty: () => textarea.value === '',
    isBlank,
    /** @param {string} command left to be checked and sent, never sent from here */
    writeShellCommand(command) {
      if (textarea.disabled) {
        onNotice(FAILED_NOTICE);
        return;
      }
      recall = null;
      const text = `!${command}`;
      replaceText(text, text.length);
      textarea.focus();
    },
    /** @param {string[]} sessionIds sessions that no longer exist: their pending attachments go with them */
    forget(sessionIds) {
      for (const sessionId of sessionIds) {
        attachments.clear(sessionId);
      }
      if (sessionIds.includes(draftKey)) {
        tray.update(attachments.list(draftKey));
        syncSend();
      }
    },
    /** @param {AppState} state */
    update(state) {
      const { route } = state;
      form.hidden = route.view === 'home';
      if (route.view === 'home') {
        attachable = false;
        return;
      }
      const key = route.id;
      const summary = openSummary(state);
      const isHistory = !summary;
      const past = state.past.items.find((item) => item.id === route.id);

      dropGoneSessions(state);
      syncLimits(state);
      const failed = summary?.status === 'failed';
      commandsLive = summary !== undefined && !failed;
      const nextSkills = commandsLive ? state.skills[key] : undefined;
      const skillsChanged = nextSkills !== skills;
      skills = nextSkills;
      transcript = shownTranscript(state, route.id)?.transcript ?? null;
      if (key !== draftKey) {
        recall = null;
        attachments.release(draftKey);
        leftDrafts.set(draftKey, textarea.value);
        leftDrafts.delete(key);
        draftKey = key;
        textarea.value = state.drafts[key] ?? '';
        autosize();
        tray.update(attachments.list(key));
        dismissed = null;
        menu.hide();
      } else if ((skillsChanged || !commandsLive) && menu.isOpen()) {
        syncCommands();
      }
      textarea.disabled = failed;
      attach.disabled = failed;
      const overlays = openOverlays(state, false);
      const hasOverlay = (/** @type {string[]} */ ...names) =>
        overlays.some((name) => names.includes(name));
      attachable = !failed && !hasOverlay('help', 'picker', 'switcher');
      const agent = agentLabel(state, summary);
      textarea.placeholder = placeholderOf(failed, isHistory, agent);
      stop.title = withShortcut(`Stop ${agent}`, KEYS.escape).title;
      shellBadge.title = `Runs on the host as you, without asking, and ${agent} answers its output`;

      stop.hidden = !isBusy(summary);

      const warn = isHistory && past?.recentlyActive === true;
      warning.hidden = !warn;
      if (warn !== warned) {
        warned = warn;
        warning.textContent = warn ? 'This session may be open in a terminal.' : '';
      }
      syncSend();
      if (wantsFocus && !textarea.disabled && !hasOverlay('picker', 'switcher')) {
        wantsFocus = false;
        textarea.focus();
      }
    },
  };
}
