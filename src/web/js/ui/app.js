import { TICK_MS } from '../constants.js';
import {
  agentLabel,
  cleanupCap,
  hasModal,
  isBusy,
  offersHarnesses,
  openOverlays,
  openSessionId,
  openSubject,
  openSummary,
  sendableNow,
  sidebarOrder,
} from '../lib/selectors.js';
import { POPOVERS } from '../lib/state.js';
import { wrapIndex } from '../lib/listbox.js';
import { isStandalone } from './platform.js';
import { isEditable, make, setChildren, setCss } from './dom.js';
import { createComposer } from './composer.js';
import { createHeader } from './header.js';
import { createActivityPanel } from './activity-panel.js';
import { createConnectionBanner } from './connection-banner.js';
import { createCleanupDialog } from './cleanup-dialog.js';
import { createDeleteDialog } from './delete-dialog.js';
import { createImageViewer } from './image-viewer.js';
import { createLogin } from './login.js';
import { createPicker } from './picker.js';
import { createPinned } from './permission-card.js';
import { createHelp } from './help.js';
import { createSidebar } from './sidebar.js';
import { setCopyFailureHandler } from './copy-button.js';
import { createToast } from './toast.js';
import { createSwitcher } from './switcher.js';
import { createWakeOverlay } from './wake-overlay.js';
import { createTranscriptView } from './transcript-view.js';

/** @typedef {import('../lib/state.js').AppState} AppState */
/** @typedef {import('../lib/keymap.js').Command} Command */
/** @typedef {import('../lib/keymap.js').KeyContext} KeyContext */
/** @typedef {import('../../../protocol.js').PermissionMode} PermissionMode */
/** @typedef {import('../../../protocol.js').EffortLevel} EffortLevel */
/** @typedef {import('../../../protocol.js').DecisionBody} DecisionBody */
/** @typedef {import('../../../protocol.js').Attachment} Attachment */
/** @typedef {import('../../../protocol.js').PastSession} PastSession */
/** @typedef {import('../../../protocol.js').CleanupBody} CleanupBody */
/** @typedef {import('../lib/mcp.js').McpAuthStart} McpAuthStart */
/** @typedef {{ok: true, result: any}|{ok: false, code: string, message: string}} McpOutcome */
/** @typedef {{recent: boolean, message: string}} DeleteFailure recent: the session was active in the last two minutes, so only a forced delete goes through */
/**
 * @typedef {object} Actions
 * @property {() => void} newSession    a session in the directory of the open or last used project
 * @property {(path: string, harness: string|null) => Promise<string|null>} startIn  a session in a directory the server accepts, else its complaint; harness null leaves it to the server
 * @property {(cwd: string|null) => void} setFilter
 * @property {(show: boolean) => void} setShowArchived
 * @property {(item: PastSession, archived: boolean, force?: boolean) => void} archiveSession  archiving offers an undo
 * @property {(sessionId: string) => void} forceArchive  archives a session that was active in the last two minutes
 * @property {(sessionId: string) => void} undoArchive
 * @property {(item: {id: string, title: string, cwd: string}) => void} askDelete  opens the confirmation, nothing is deleted yet
 * @property {(sessionId: string, force: boolean) => Promise<DeleteFailure|null>} deleteSession  the server's complaint, else null once deleted
 * @property {(cwd: string|null) => void} openCleanup  the project it starts with, null for every project
 * @property {() => void} closeDialog
 * @property {(sessionId: string, uuid: string, index: number, label: string) => void} openImage
 * @property {(sessionId: string, uuid: string, index: number) => Promise<import('../lib/attempt.js').Answer<Blob>>} loadImage  the image, or why it could not be read
 * @property {(body: CleanupBody) => Promise<{count: number}|{error: string}>} previewCleanup  a dry run
 * @property {(body: CleanupBody) => Promise<string|null>} runCleanup  the server's complaint, else null once done
 * @property {(sessionId: string) => void} openSession
 * @property {() => void} loadMore
 * @property {(sessionId: string) => void} retryHistory
 * @property {() => void} retryStream    reconnect after the server refused another stream
 * @property {(text: string, attachments: Attachment[], options: {shell: boolean, now: boolean, target?: string}) => Promise<boolean>} send shell: text is a `!` command, without the `!`; now: the running turn gives way to the message; target: the session id it was written for
 * @property {(sessionId: string, uuid: string) => Promise<boolean>} sendNow  makes the running turn give way to a queued message; false when it failed, already told
 * @property {(message: string) => void} notify
 * @property {() => void} interrupt
 * @property {(sessionId: string, taskId: string) => Promise<boolean>} stopTask  false when it failed, already told
 * @property {(sessionId: string, mode: PermissionMode) => Promise<{permissionMode: PermissionMode}|null>} setMode  the mode now in effect, null when the change failed
 * @property {(mode: PermissionMode) => void} setDraftMode
 * @property {(sessionId: string, model: string) => Promise<{model: string}|null>} setModel  the model now in effect, null when the change failed
 * @property {(sessionId: string, effort: EffortLevel) => Promise<{effort: EffortLevel}|null>} setEffort  the level now in effect, null when the change failed
 * @property {(sessionId: string, requestId: string, body: DecisionBody) => Promise<boolean>} decide
 * @property {(sessionId: string) => void} resume
 * @property {(sessionId: string, upToMessageId: string) => Promise<void>} fork  copies the session up to that message, then resumes and opens the copy
 * @property {(sessionId: string) => void} closeSession
 * @property {(message: string) => Promise<boolean>} confirm
 * @property {() => void} toggleNotify
 * @property {(theme: string) => void} setTheme
 * @property {(cwd: string) => void} toggleFold
 * @property {(width: number) => void} resizeSidebar
 * @property {() => void} saveSidebarWidth  kept for the next visits
 * @property {(open: boolean) => void} setDrawer
 * @property {(open: boolean) => void} setHelp
 * @property {(open: boolean) => void} setPicker
 * @property {(open: boolean) => void} setSwitcher
 * @property {(popover: import('../lib/state.js').Popover|null) => void} setPopover
 * @property {(sessionId: string) => Promise<import('../lib/attempt.js').Answer<import('../../../protocol.js').Skill[]>>} loadSkills  the skills, also kept in the store, or why they could not be read
 * @property {(sessionId: string) => void} startRename  opens the session with its title ready to edit
 * @property {(sessionId: string, title: string) => Promise<string|null>} renameSession  the server's complaint, else null once renamed
 * @property {() => void} endRename
 * @property {(sessionId: string) => Promise<void>} compact
 * @property {(open: boolean) => void} setActivity
 * @property {(key: string, text: string) => void} changeDraft
 * @property {(value: string) => Promise<void>} login
 * @property {() => void} signOut
 * @property {() => void} reload
 * @property {(sessionId: string, name: string) => Promise<McpOutcome>} reconnectMcp
 * @property {(sessionId: string, name: string, enabled: boolean) => Promise<McpOutcome>} setMcpEnabled
 * @property {(sessionId: string, name: string) => Promise<McpOutcome>} startMcpAuth
 * @property {(sessionId: string, name: string, address: string) => Promise<McpOutcome>} finishMcpAuth
 * @property {(sessionId: string, name: string) => Promise<McpOutcome>} signOutMcp
 */

/**
 * @param {object} deps
 * @param {{getState: () => AppState, subscribe: (listener: () => void) => () => void}} deps.store
 * @param {Actions} deps.actions
 * @param {HTMLElement} deps.root
 */
export function createApp({ store, actions, root }) {
  const openPicker = () => actions.setPicker(true);
  const sidebar = createSidebar({
    onNew: openPicker,
    onOpen(sessionId) {
      actions.openSession(sessionId);
      if (openSessionId(store.getState()) === sessionId) {
        composer.focus();
      } else {
        composer.focusWhenReady();
      }
    },
    onMore: actions.loadMore,
    onFilter: actions.setFilter,
    onShowArchived: actions.setShowArchived,
    onArchive: actions.archiveSession,
    onDelete: actions.askDelete,
    onRename: actions.startRename,
    onClose: actions.closeSession,
    onCleanup: actions.openCleanup,
    onSignOut: actions.signOut,
    onTheme: actions.setTheme,
    onFold: actions.toggleFold,
    onResize: actions.resizeSidebar,
    onResizeEnd: actions.saveSidebarWidth,
  });
  const header = createHeader({
    now: () => Date.now(),
    onMenu: () => actions.setDrawer(true),
    onMode: actions.setMode,
    onDraftMode: actions.setDraftMode,
    onModel: actions.setModel,
    onEffort: actions.setEffort,
    onResume: actions.resume,
    onClose: actions.closeSession,
    onBell: actions.toggleNotify,
    onPopover: actions.setPopover,
    onRenameStart: actions.startRename,
    onRename: actions.renameSession,
    onRenameEnd: actions.endRename,
    onActivity: actions.setActivity,
    onCompact: actions.compact,
    onStopTask: actions.stopTask,
    mcp: actions,
  });
  const transcript = createTranscriptView({
    actions: {
      ...actions,
      newSession: openPicker,
      writeShellCommand: (command) => composer.writeShellCommand(command),
    },
  });
  const pinned = createPinned({ decide: actions.decide });
  const composer = createComposer({
    onDraft: actions.changeDraft,
    onSend: actions.send,
    onInterrupt: actions.interrupt,
    onNotice: actions.notify,
    loadSkills: actions.loadSkills,
  });
  const banner = createConnectionBanner({ onRetry: actions.retryStream, onReload: actions.reload });
  const activity = createActivityPanel({ onClose: () => actions.setActivity(false) });
  const help = createHelp({
    onClose: () => actions.setHelp(false),
    fallbackFocus: () => composer.focus(),
  });
  const picker = createPicker({
    onCancel: () => actions.setPicker(false),
    onStart: async (path, harness) => {
      const complaint = await actions.startIn(path, harness);
      if (complaint === null) {
        composer.focusWhenReady();
      }
      return complaint;
    },
    onMode: actions.setDraftMode,
  });
  const switcher = createSwitcher({
    onClose: () => actions.setSwitcher(false),
    onOpen: (sessionId) => {
      actions.setSwitcher(false);
      actions.openSession(sessionId);
      composer.focusWhenReady();
    },
  });
  const deleteDialog = createDeleteDialog({
    onCancel: actions.closeDialog,
    onConfirm: actions.deleteSession,
    fallbackFocus: () => sidebar.focusFallback(),
  });
  const cleanupDialog = createCleanupDialog({
    onCancel: actions.closeDialog,
    onPreview: actions.previewCleanup,
    onRun: actions.runCleanup,
  });
  const imageViewer = createImageViewer({
    onClose: actions.closeDialog,
    onLoad: actions.loadImage,
    fallbackFocus: () => composer.focus(),
  });
  const login = createLogin({ onSubmit: actions.login });
  const toast = createToast({ onUndo: actions.undoArchive, onForce: actions.forceArchive });
  const wakeOverlay = createWakeOverlay();
  setCopyFailureHandler(() => actions.notify('Could not copy to the clipboard'));
  const announcer = make('div', { class: 'sr-only', 'aria-live': 'polite' });
  const scrim = make('div', { class: 'scrim', on: { click: () => actions.setDrawer(false) } });
  const main = make(
    'main',
    { class: 'main' },
    header.el,
    banner.el,
    transcript.el,
    pinned.el,
    composer.el,
  );
  const layout = make(
    'div',
    { class: 'app' },
    sidebar.el,
    scrim,
    main,
    activity.el,
    help.el,
    picker.el,
    switcher.el,
    deleteDialog.el,
    cleanupDialog.el,
    imageViewer.el,
    toast.el,
    wakeOverlay.el,
  );
  const boot = make('div', { class: 'boot' }, 'Loading…');

  /** @type {Node|null} */
  let shown = null;
  let queued = false;

  /** @param {Node} node */
  function show(node) {
    if (shown !== node) {
      shown = node;
      root.replaceChildren(node, announcer);
    }
  }

  /** @param {AppState} state */
  function render(state) {
    if (state.boot === 'loading') {
      show(boot);
      return;
    }
    if (state.boot === 'login') {
      show(login.el);
      login.update(state.loginError, state.lastName);
      return;
    }
    show(layout);
    const modal = hasModal(openOverlays(state, false));
    // Browsers drop focus() into an inert page and blur what goes inert, so the page is freed
    // before the updates that focus the composer and made inert after the overlays saw their opener.
    if (!modal) {
      setBehindInert(false);
    }
    layout.dataset.drawer = state.ui.drawerOpen ? 'open' : 'closed';
    setCss(layout, '--sidebar-width', `${state.sidebarWidth}px`);
    sidebar.update(state, Date.now());
    header.update(state);
    banner.update(state);
    transcript.update(state);
    pinned.update(state);
    layout.dataset.activity = activity.update(state) ? 'open' : 'closed';
    picker.update(state, state.ui.pickerOpen);
    composer.update(state);
    help.update(state.ui.helpOpen);
    deleteDialog.update(state.ui.dialog);
    cleanupDialog.update(state.ui.dialog, cleanupCap(state));
    imageViewer.update(state.ui.dialog);
    // After the overlays it replaces, so their focus return comes first and the search box keeps it
    switcher.update(state, state.ui.switcherOpen);
    toast.update(state.ui);
    wakeOverlay.update(state.ui.wake);
    if (modal) {
      setBehindInert(true);
    }
  }

  const popoverClosers = /** @type {Record<import('../lib/state.js').Popover, () => void>} */ (
    Object.fromEntries(POPOVERS.map((name) => [name, () => actions.setPopover(null)]))
  );
  /** @type {Record<import('../lib/selectors.js').Overlay, () => void>} */
  const closers = {
    dialog: () => actions.closeDialog(),
    activity: () => actions.setActivity(false),
    picker: () => actions.setPicker(false),
    switcher: () => actions.setSwitcher(false),
    help: () => actions.setHelp(false),
    ...popoverClosers,
    drawer: () => actions.setDrawer(false),
  };

  /** @param {AppState} state */
  function closeOverlays(state) {
    for (const name of openOverlays(state, false)) {
      if (name !== 'drawer') {
        closers[name]();
      }
    }
  }

  /** @param {boolean} inert */
  function setBehindInert(inert) {
    for (const behind of [sidebar.el, main, activity.el]) {
      behind.inert = inert;
    }
  }

  function schedule() {
    if (queued) {
      return;
    }
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      render(store.getState());
    });
  }

  store.subscribe(schedule);

  /**
   * @param {number} direction
   */
  function moveSelection(direction) {
    const state = store.getState();
    const ids = sidebarOrder(state);
    if (ids.length === 0) {
      return;
    }
    const { route } = state;
    const current = route.view === 'session' ? ids.indexOf(route.id) : -1;
    const next =
      current === -1 && direction < 0 ? ids.length - 1 : wrapIndex(current, direction, ids.length);
    actions.openSession(ids[next]);
  }

  /** @param {AppState} state */
  async function closeOpenSession(state) {
    const summary = openSummary(state);
    if (summary === undefined) {
      return;
    }
    if (
      isBusy(summary) &&
      !(await actions.confirm(
        `${agentLabel(state, summary)} is working in this session. Close it?`,
      ))
    ) {
      return;
    }
    actions.closeSession(summary.id);
  }

  return {
    start() {
      render(store.getState());
      setInterval(schedule, TICK_MS);
    },
    /** @param {string} text */
    announce(text) {
      setChildren(announcer, text);
    },
    focusLogin: () => login.focus(),
    /** @param {string[]} sessionIds sessions whose drafts are gone */
    forgetDrafts: (sessionIds) => composer.forget(sessionIds),
    /**
     * @param {KeyboardEvent} event
     * @returns {KeyContext}
     */
    keyContext(event) {
      const state = store.getState();
      const target = event.target;
      const inEditable = isEditable(target);
      const inComposer = composer.isFocused();
      const subject = openSubject(state);
      return {
        inComposer,
        composerEmpty: inComposer && composer.isEmpty(),
        inEditable,
        overlayOpen: openOverlays(state, activity.hasFocus()).length > 0,
        modalOpen: hasModal(openOverlays(state, false)),
        justComposed: composer.justComposed(),
        busy: isBusy(openSummary(state)),
        liveSession: subject?.live === true,
        sessionOnScreen: subject !== null,
        standalone: isStandalone(),
        interruptible:
          inComposer ||
          target === document.body ||
          (target instanceof Node && transcript.el.contains(target)),
        pending: event.altKey || event.ctrlKey || event.metaKey ? pinned.target() : null,
      };
    },
    /** @param {Command} command */
    handle(command) {
      const state = store.getState();
      switch (command) {
        case 'send':
          composer.submit();
          break;
        case 'sendNow': {
          if (!composer.isBlank()) {
            composer.submit({ now: true });
            break;
          }
          const summary = openSummary(state);
          const uuid = sendableNow(summary);
          if (summary && uuid !== null) {
            actions.sendNow(summary.id, uuid);
          }
          break;
        }
        case 'close':
          closers[openOverlays(state, activity.hasFocus())[0] ?? 'drawer']();
          break;
        case 'interrupt':
          actions.interrupt();
          break;
        case 'allow':
        case 'allowSession':
        case 'deny':
          pinned.trigger(command);
          break;
        case 'newSession':
          // The picker is where a new session chooses its harness
          if (offersHarnesses(state)) {
            actions.setPicker(true);
            break;
          }
          actions.setPicker(false);
          actions.newSession();
          composer.focusWhenReady();
          break;
        case 'pickProject':
          actions.setPicker(true);
          break;
        case 'activity':
          actions.setActivity(!state.ui.activityOpen);
          break;
        case 'previousSession':
          moveSelection(-1);
          break;
        case 'nextSession':
          moveSelection(1);
          break;
        case 'quickSwitch':
          if (!state.ui.switcherOpen) {
            closeOverlays(state);
          }
          actions.setSwitcher(!state.ui.switcherOpen);
          break;
        case 'closeSession':
          closeOpenSession(state);
          break;
        case 'deleteSession': {
          const subject = openSubject(state);
          if (subject !== null) {
            actions.askDelete(subject);
          }
          break;
        }
        case 'focusComposer':
          composer.focus();
          break;
        case 'help':
          actions.setHelp(true);
          break;
        case 'newline':
          break;
      }
    },
  };
}
