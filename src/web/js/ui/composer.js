import { COMPOSER_MAX_HEIGHT_RATIO, ICON_LARGE, ICON_MEDIUM, ICON_SMALL } from '../constants.js';
import { createAttachments } from '../lib/attachments.js';
import { createAttachmentTray } from './attachment-tray.js';
import { make, setCss } from './dom.js';
import { icon } from './icons.js';
import { identifyImages, readImage } from './image-files.js';
import { installImageInput } from './image-input.js';

/** @typedef {import('../lib/store.js').AppState} AppState */
/** @typedef {import('../../../protocol.js').ImageAttachment} ImageAttachment */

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
 * @param {(text: string, images: ImageAttachment[]) => Promise<boolean>} deps.onSend
 * @param {() => void} deps.onInterrupt
 * @param {(message: string) => void} deps.onNotice
 */
export function createComposer({ onDraft, onSend, onInterrupt, onNotice }) {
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
  const box = make(
    'div',
    { class: 'composer-box' },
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

  function autosize() {
    setCss(textarea, 'height', 'auto');
    const max = Math.round(window.innerHeight * COMPOSER_MAX_HEIGHT_RATIO);
    setCss(textarea, 'height', `${Math.min(textarea.scrollHeight, max)}px`);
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
    const empty = textarea.value.trim() === '' && attachments.list(draftKey).length === 0;
    send.disabled = textarea.disabled || sending || empty;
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
    const text = textarea.value.trim();
    const queued = attachments.list(draftKey);
    if ((text === '' && queued.length === 0) || textarea.disabled || sending) {
      return;
    }
    sending = true;
    form.setAttribute('aria-busy', 'true');
    send.disabled = true;
    const sentKey = draftKey;
    const images = await encode(queued);
    const sent = images !== null && (await onSend(text, images));
    sending = false;
    form.removeAttribute('aria-busy');
    if (sent) {
      attachments.remove(
        sentKey,
        queued.map((item) => item.key),
      );
      if (sentKey === draftKey && textarea.value.trim() === text) {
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
    autosize();
    syncSend();
    onDraft(draftKey, textarea.value);
  });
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
      if (key !== draftKey) {
        attachments.release(draftKey);
        draftKey = key;
        textarea.value = state.drafts[key] ?? '';
        autosize();
        tray.update(attachments.list(key));
      }
      const failed = summary?.status === 'failed';
      textarea.disabled = failed;
      attach.disabled = failed;
      attachable = !failed && !state.ui.helpOpen && !state.ui.pickerOpen;
      textarea.placeholder = placeholderOf(failed, isHistory);

      stop.hidden = summary?.status !== 'running' && summary?.status !== 'awaiting';

      const warn = isHistory && past?.recentlyActive === true;
      warning.hidden = !warn;
      if (warn !== warned) {
        warned = warn;
        warning.textContent = warn ? 'This session may be open in a terminal.' : '';
      }
      syncSend();
      if (wantsFocus && !textarea.disabled && !state.ui.pickerOpen) {
        wantsFocus = false;
        textarea.focus();
      }
    },
  };
}
