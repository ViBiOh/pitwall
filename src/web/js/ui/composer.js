import { COMPOSER_MAX_HEIGHT_RATIO, ICON_LARGE, ICON_MEDIUM, ICON_SMALL } from '../constants.js';
import { createAttachments } from '../lib/attachments.js';
import { commandQuery, completeCommand, matchCommands, shellCommandOf } from '../lib/commands.js';
import { promptHistory, recallStep } from '../lib/recall.js';
import { createAttachmentTray } from './attachment-tray.js';
import { createCommandMenu } from './command-menu.js';
import { make, setCss } from './dom.js';
import { icon } from './icons.js';
import { identifyImages, readImage } from './image-files.js';
import { installImageInput } from './image-input.js';

/** @typedef {import('../lib/store.js').AppState} AppState */
/** @typedef {import('../../../protocol.js').ImageAttachment} ImageAttachment */
/** @typedef {import('../../../protocol.js').Skill} Skill */
/** @typedef {import('../lib/transcript.js').Transcript} Transcript */

/**
 * @param {AppState} state
 * @param {string} sessionId
 * @returns {Transcript|null} what the transcript view shows: the live transcript, else the history one
 */
function transcriptOf(state, sessionId) {
  const past = state.history[sessionId];
  return state.live[sessionId] ?? (past && 'order' in past ? past : null);
}

/**
 * @param {boolean} failed
 * @param {boolean} isHistory
 * @returns {string}
 */
function placeholderOf(failed, isHistory) {
  if (failed) {
    return 'This session failed. Resume it to continue.';
  }
  return isHistory ? 'Continue this session…' : 'Message Claude…';
}

/**
 * @param {object} deps
 * @param {(key: string, text: string) => void} deps.onDraft
 * @param {(text: string, images: ImageAttachment[], options: {shell: boolean}) => Promise<boolean>} deps.onSend shell: text is a command to run on the host, without its `!`
 * @param {() => void} deps.onInterrupt
 * @param {(message: string) => void} deps.onNotice
 * @param {(sessionId: string) => Promise<Skill[]|string>} deps.loadSkills the skills land in the store; a string says why they could not be read
 */
export function createComposer({ onDraft, onSend, onInterrupt, onNotice, loadSkills }) {
  const attachments = createAttachments({
    createUrl: (/** @type {File} */ file) => URL.createObjectURL(file),
    revokeUrl: (url) => URL.revokeObjectURL(url),
  });
  const warning = make('p', { class: 'composer-warning', role: 'status', hidden: true });
  const tray = createAttachmentTray({ onRemove: removeImage });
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
  const attach = /** @type {HTMLButtonElement} */ (
    make(
      'button',
      {
        type: 'button',
        class: 'icon-button',
        'aria-label': 'Attach images',
        title: 'Attach images (or paste or drop them)',
      },
      icon('paperclip', ICON_LARGE),
    )
  );
  const stop = make(
    'button',
    { type: 'button', class: 'secondary', hidden: true, 'aria-label': 'Stop' },
    icon('stop', ICON_SMALL),
    'Stop',
  );
  const send = /** @type {HTMLButtonElement} */ (
    make(
      'button',
      { type: 'submit', class: 'primary', 'aria-label': 'Send' },
      icon('send', ICON_MEDIUM),
    )
  );
  const shellBadge = make(
    'span',
    {
      class: 'shell-badge',
      hidden: true,
      title: 'Runs on the host as you, without asking, and Claude answers its output',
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
    textarea,
    make(
      'div',
      { class: 'drop-hint', 'aria-hidden': 'true' },
      icon('image', ICON_LARGE),
      'Drop images to attach',
    ),
  );
  const form = make(
    'form',
    { class: 'composer' },
    warning,
    box,
    make(
      'div',
      { class: 'composer-row' },
      attach,
      picker,
      shellBadge,
      make('span', { class: 'spacer' }),
      stop,
      send,
    ),
  );

  let draftKey = '';
  /** @type {import('../lib/images.js').ImageLimits|null} */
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

  let measuredLength = 0;
  /** @type {string|null} */
  let appliedHeight = null;
  // Every style written here lays out the whole column, which the transcript above feels while it
  // follows a reply. So typing that keeps the line count writes nothing, and only text that got
  // shorter collapses the box to measure it, with the box held at its height meanwhile.
  function autosize() {
    const shorter = textarea.value.length < measuredLength;
    measuredLength = textarea.value.length;
    if (!shorter && textarea.scrollHeight <= textarea.clientHeight) {
      return;
    }
    if (shorter) {
      setCss(box, 'min-height', `${box.getBoundingClientRect().height}px`);
      setCss(textarea, 'height', 'auto');
    }
    const max = Math.round(window.innerHeight * COMPOSER_MAX_HEIGHT_RATIO);
    const height = `${Math.min(textarea.scrollHeight, max)}px`;
    if (shorter || height !== appliedHeight) {
      setCss(textarea, 'height', height);
      appliedHeight = height;
    }
    if (shorter) {
      setCss(box, 'min-height', '');
    }
  }

  async function requestSkills() {
    const key = draftKey;
    if (requested.has(key)) {
      return;
    }
    requested.add(key);
    const loaded = await loadSkills(key).finally(() => requested.delete(key));
    if (typeof loaded === 'string') {
      skillProblems.set(key, loaded);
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

  /** @param {string} name */
  function pickCommand(name) {
    const { text, caret } = completeCommand(textarea.value, name);
    textarea.value = text;
    textarea.setSelectionRange(caret, caret);
    menu.hide();
    autosize();
    syncSend();
    onDraft(draftKey, text);
    textarea.focus();
  }

  /** @param {KeyboardEvent} event */
  function steerCommands(event) {
    if (!menu.isOpen() || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      menu.move(event.key === 'ArrowDown' ? 1 : -1);
      return;
    }
    // The page would otherwise take Escape to stop the turn and Enter to send
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      dismissed = textarea.value;
      menu.hide();
      return;
    }
    const name = menu.current();
    if (name !== null && (event.key === 'Enter' || event.key === 'Tab') && !event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      pickCommand(name);
    }
  }

  /**
   * Up and Down step through the prompts sent before, like a shell, as long as the box is empty or
   * holds a recalled prompt nobody edited, and the caret sits on the line the key leaves.
   * @param {KeyboardEvent} event
   */
  function recallPrompt(event) {
    if (
      event.defaultPrevented ||
      (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') ||
      event.isComposing ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      textarea.disabled
    ) {
      return;
    }
    const older = event.key === 'ArrowUp';
    if (recall === null && (!older || textarea.value !== '')) {
      return;
    }
    const { value, selectionStart, selectionEnd } = textarea;
    const onEdge = older
      ? !value.slice(0, selectionStart).includes('\n')
      : !value.slice(selectionEnd).includes('\n');
    if (!onEdge) {
      return;
    }
    const current = recall ?? { history: promptHistory(transcript), position: -1 };
    const step = recallStep(current.history, current.position, older ? 1 : -1);
    if (step === null) {
      return;
    }
    event.preventDefault();
    recall = step.position === -1 ? null : { history: current.history, position: step.position };
    textarea.value = step.text;
    textarea.setSelectionRange(step.text.length, step.text.length);
    autosize();
    syncSend();
    onDraft(draftKey, step.text);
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
      picker.setAttribute('accept', limits.imageMediaTypes.join(','));
    }
  }

  function syncSend() {
    const command = shellCommandOf(textarea.value);
    const shell = command !== null;
    const empty = shell
      ? command === ''
      : textarea.value.trim() === '' && attachments.list(draftKey).length === 0;
    send.disabled = textarea.disabled || sending || empty;
    shellBadge.hidden = !shell;
    box.toggleAttribute('data-shell', shell);
  }

  function syncImages() {
    tray.update(attachments.list(draftKey));
    syncSend();
  }

  /** @param {string} key */
  function removeImage(key) {
    attachments.remove(draftKey, [key]);
    syncImages();
    textarea.focus();
  }

  /** @param {File[]} files */
  async function addImages(files) {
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
      syncImages();
    }
  }

  /**
   * @param {{file: File}[]} queued
   * @returns {Promise<ImageAttachment[]|null>}
   */
  async function encode(queued) {
    try {
      return await Promise.all(queued.map((item) => readImage(item.file)));
    } catch {
      onNotice('Could not read an attached image');
      return null;
    }
  }

  async function submit() {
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
      onNotice('A shell command cannot carry images: remove them, or the !');
      return;
    }
    sending = true;
    form.setAttribute('aria-busy', 'true');
    send.disabled = true;
    const sentKey = draftKey;
    const images = await encode(queued);
    const sent = images !== null && (await onSend(text, images, { shell: command !== null }));
    sending = false;
    form.removeAttribute('aria-busy');
    if (sent) {
      attachments.remove(
        sentKey,
        queued.map((item) => item.key),
      );
      if (sentKey === draftKey && textarea.value.trim() === typed) {
        recall = null;
        textarea.value = '';
        onDraft(draftKey, '');
        autosize();
      }
    }
    syncImages();
  }

  installImageInput({
    textarea,
    canAttach: () => attachable,
    onFiles(files) {
      addImages(files);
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
    addImages(Array.from(picker.files ?? []));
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
    /** @param {string[]} sessionIds sessions that no longer exist: their pending images go with them */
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
      const key = route.view === 'draft' ? 'new' : route.id;
      const summary =
        route.view === 'session'
          ? state.sessions.find((session) => session.id === route.id)
          : undefined;
      const isHistory = route.view === 'session' && !summary;
      const past =
        route.view === 'session'
          ? state.past.items.find((item) => item.id === route.id)
          : undefined;

      dropGoneSessions(state);
      syncLimits(state);
      const failed = summary?.status === 'failed';
      commandsLive = summary !== undefined && !failed;
      const nextSkills = commandsLive ? state.skills[key] : undefined;
      const skillsChanged = nextSkills !== skills;
      skills = nextSkills;
      transcript = route.view === 'session' ? transcriptOf(state, route.id) : null;
      if (key !== draftKey) {
        recall = null;
        attachments.release(draftKey);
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
      attachable = !failed && !state.ui.helpOpen && !state.ui.pickerOpen && !state.ui.switcherOpen;
      textarea.placeholder = placeholderOf(failed, isHistory);

      stop.hidden = summary?.status !== 'running' && summary?.status !== 'awaiting';

      const warn = isHistory && past?.recentlyActive === true;
      warning.hidden = !warn;
      if (warn !== warned) {
        warned = warn;
        warning.textContent = warn ? 'This session may be open in a terminal.' : '';
      }
      syncSend();
      if (wantsFocus && !textarea.disabled && !state.ui.pickerOpen && !state.ui.switcherOpen) {
        wantsFocus = false;
        textarea.focus();
      }
    },
  };
}
