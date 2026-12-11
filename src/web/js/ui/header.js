import {
  CONTEXT_FULL_PERCENT,
  CONTEXT_WARN_PERCENT,
  ICON_LARGE,
  ICON_SMALL,
  ICON_XLARGE,
  TASK_TICK_MS,
  TITLE_MAX_CHARS,
} from '../constants.js';
import {
  STATUS_LABELS,
  contextLabel,
  contextLevel,
  cost,
  oneLine,
  resumeCommand,
  revealInvisible,
} from '../lib/format.js';
import { mcpSummary } from '../lib/mcp.js';
import { effortChoices, modelChoices } from '../lib/models.js';
import { projectLabels, projectName } from '../lib/projects.js';
import { backgroundLabel, queuedLabel } from '../lib/tasks.js';
import { currentTheme, productName } from '../lib/theme.js';
import { isBusy, knownDirectories, newSessionCwd, openCwd, openSummary } from '../lib/selectors.js';
import { make, setChildren } from './dom.js';
import { icon } from './icons.js';
import { KEYS, withShortcut } from './platform.js';
import { createChoiceSelect, withIcon } from './choice-select.js';
import { createMcpPanel } from './mcp-panel.js';
import { createModeSelect } from './mode-select.js';
import { createCompactPopover } from './compact-popover.js';
import { createTaskPopover } from './task-popover.js';
import { createTerminalPopover } from './terminal-popover.js';
import { createTitleEditor } from './title-editor.js';

/** @typedef {import('../lib/store.js').AppState} AppState */
/** @typedef {import('../../../protocol.js').PermissionMode} PermissionMode */
/** @typedef {import('../../../protocol.js').EffortLevel} EffortLevel */

/**
 * A new session starts on the default model and the server's default effort unless they are
 * picked, from the list the latest session reported.
 * @param {AppState} state
 * @param {boolean} live
 * @param {boolean} draft
 * @returns {{models: import('../../../protocol.js').ModelOption[], model: string|null, effort: EffortLevel|null}}
 */
function picksOf(state, live, draft) {
  const none = { models: [], model: null, effort: null };
  if (draft) {
    if (state.info === null) {
      return none;
    }
    return {
      models: state.draftModels,
      model: state.draftModel ?? 'default',
      effort: state.draftEffort ?? state.info.defaultEffort,
    };
  }
  const summary = openSummary(state);
  if (!live || summary === undefined) {
    return none;
  }
  return {
    models: state.models[summary.id] ?? [],
    model: summary.model,
    effort: summary.effort,
  };
}

/**
 * @param {object} deps
 * @param {() => void} deps.onMenu
 * @param {(id: string, mode: PermissionMode) => Promise<{permissionMode: PermissionMode}|null>} deps.onMode resolves the mode in effect, null on failure
 * @param {(mode: PermissionMode) => void} deps.onDraftMode
 * @param {(id: string, model: string) => Promise<{model: string}|null>} deps.onModel resolves the model in effect, null on failure
 * @param {(id: string, effort: EffortLevel) => Promise<{effort: EffortLevel}|null>} deps.onEffort resolves the level in effect, null on failure
 * @param {(model: string) => void} deps.onDraftModel
 * @param {(effort: EffortLevel) => void} deps.onDraftEffort
 * @param {(id: string) => void} deps.onResume
 * @param {(id: string) => void} deps.onClose
 * @param {() => void} deps.onBell
 * @param {(popover: import('../lib/store.js').Popover|null) => void} deps.onPopover
 * @param {(sessionId: string) => void} deps.onRenameStart
 * @param {(sessionId: string, title: string) => Promise<string|null>} deps.onRename the server's complaint, else null once renamed
 * @param {() => void} deps.onRenameEnd
 * @param {(open: boolean) => void} deps.onActivity
 * @param {(id: string) => void} deps.onCompact sends the compaction request to the session
 * @param {(id: string, taskId: string) => Promise<boolean>} deps.onStopTask false when it failed
 * @param {Pick<import('./app.js').Actions, 'reconnectMcp'|'setMcpEnabled'|'startMcpAuth'|'finishMcpAuth'>} deps.mcp
 */
export function createHeader({
  onMenu,
  onMode,
  onDraftMode,
  onModel,
  onEffort,
  onDraftModel,
  onDraftEffort,
  onResume,
  onClose,
  onBell,
  onPopover,
  onRenameStart,
  onRename,
  onRenameEnd,
  onActivity,
  onCompact,
  onStopTask,
  mcp,
}) {
  const menu = make(
    'button',
    { type: 'button', class: 'icon-button menu-button', 'aria-label': 'Open menu' },
    icon('menu', ICON_XLARGE),
  );
  const titleEditor = createTitleEditor({
    onStart: () => onRenameStart(sessionId),
    onSave: (title) => onRename(sessionId, title),
    onCancel: () => onRenameEnd(),
  });
  const project = make('span', { class: 'topbar-project', hidden: true });
  const branch = make('span', { class: 'topbar-project topbar-branch', hidden: true });
  const branchWarning = make('span', { class: 'topbar-branch-warning', hidden: true });
  const pill = make('span', { class: 'pill', hidden: true });
  const queuedPill = make('span', { class: 'pill pill-queued', hidden: true });
  const backgroundLabelNode = make('span', { class: 'pill-label' });
  const backgroundPill = make(
    'button',
    {
      type: 'button',
      class: 'pill pill-background',
      'aria-haspopup': 'dialog',
      'aria-expanded': 'false',
      hidden: true,
    },
    make('span', { class: 'pulse-dot' }),
    backgroundLabelNode,
  );
  const popover = createTaskPopover({ onStop: (taskId) => onStopTask(sessionId, taskId) });
  const mcpDot = make('span', { class: 'mcp-dot mcp-none', 'aria-hidden': 'true' });
  const mcpLabel = make('span', { class: 'sr-only' });
  const mcpButton = make(
    'button',
    {
      type: 'button',
      class: 'pill pill-mcp',
      'aria-haspopup': 'dialog',
      'aria-expanded': 'false',
      hidden: true,
    },
    mcpDot,
    'MCP',
    mcpLabel,
  );
  const mcpPanel = createMcpPanel({
    onReconnect: (name) => mcp.reconnectMcp(sessionId, name),
    onEnable: (name, enabled) => mcp.setMcpEnabled(sessionId, name, enabled),
    onSignIn: (name) => mcp.startMcpAuth(sessionId, name),
    onFinish: (name, address) => mcp.finishMcpAuth(sessionId, name, address),
  });
  const contextMeter = /** @type {HTMLProgressElement} */ (
    make('progress', { class: 'context-meter', max: String(CONTEXT_FULL_PERCENT), hidden: true })
  );
  const costLabel = make('span', { class: 'topbar-cost muted', hidden: true });
  const compactButton = /** @type {HTMLButtonElement} */ (
    make(
      'button',
      {
        type: 'button',
        class: 'secondary small compact-button',
        'aria-haspopup': 'dialog',
        'aria-expanded': 'false',
        hidden: true,
      },
      'Compact',
    )
  );
  const compactPopover = createCompactPopover({ onConfirm: () => onCompact(sessionId) });
  const resume = make(
    'button',
    { type: 'button', class: 'secondary small', hidden: true },
    'Resume',
  );
  const close = make(
    'button',
    {
      type: 'button',
      class: 'icon-button',
      'aria-label': 'Close session',
      title: 'Close session',
      hidden: true,
    },
    icon('x', ICON_LARGE),
  );
  const activityToggle = make(
    'button',
    {
      type: 'button',
      class: 'icon-button activity-toggle',
      'aria-label': 'Activity',
      'aria-pressed': 'false',
      ...withShortcut('Activity', KEYS.activity),
      hidden: true,
    },
    icon('activity', ICON_LARGE),
  );
  const terminal = make(
    'button',
    {
      type: 'button',
      class: 'icon-button',
      'aria-label': 'Open in Claude Code',
      'aria-haspopup': 'dialog',
      'aria-expanded': 'false',
      title: 'Open in Claude Code',
      hidden: true,
    },
    icon('terminal', ICON_LARGE),
  );
  const terminalPopover = createTerminalPopover();
  const bell = /** @type {HTMLButtonElement} */ (
    make('button', { type: 'button', class: 'icon-button', 'aria-label': 'Notifications' })
  );

  let sessionId = '';
  let live = false;
  let draft = false;
  let activityOpen = false;
  let bellKey = '';
  let projectKey = '';
  let branchKey = '';
  /** @type {ReturnType<typeof setInterval>|null} */
  let elapsedTimer = null;
  /** @type {import('../../../protocol.js').BackgroundTask[]} */
  let shownTasks = [];
  const modeSelect = createModeSelect({
    onChange: async (mode) => {
      if (live) {
        const outcome = await onMode(sessionId, mode);
        return outcome === null ? null : { mode: outcome.permissionMode };
      }
      onDraftMode(mode);
      return { mode };
    },
  });
  const modelSelect = createChoiceSelect({
    name: 'Model',
    className: 'model-select',
    onChange: async (model) => {
      if (draft) {
        onDraftModel(model);
        return model;
      }
      return (await onModel(sessionId, model))?.model ?? null;
    },
  });
  const effortSelect = createChoiceSelect({
    name: 'Effort',
    className: 'effort-select',
    onChange: async (value) => {
      // The select only offers the levels the server listed
      const level = /** @type {EffortLevel} */ (value);
      if (draft) {
        onDraftEffort(level);
        return value;
      }
      return (await onEffort(sessionId, level))?.effort ?? null;
    },
  });
  menu.addEventListener('click', () => onMenu());
  activityToggle.addEventListener('click', () => onActivity(!activityOpen));
  bell.addEventListener('click', () => onBell());
  resume.addEventListener('click', () => onResume(sessionId));
  close.addEventListener('click', () => onClose(sessionId));

  const root = make(
    'header',
    { class: 'topbar' },
    menu,
    make(
      'div',
      { class: 'topbar-heading' },
      titleEditor.el,
      make('div', { class: 'topbar-meta' }, project, branch, branchWarning),
    ),
    pill,
    queuedPill,
    backgroundPill,
    mcpButton,
    make('span', { class: 'spacer' }),
    withIcon('model', modelSelect.el),
    withIcon('effort', effortSelect.el),
    withIcon('mode', modeSelect.el),
    contextMeter,
    compactButton,
    costLabel,
    resume,
    terminal,
    activityToggle,
    close,
    bell,
    popover.el,
    mcpPanel.el,
    terminalPopover.el,
    compactPopover.el,
  );

  /** @type {{name: import('../lib/store.js').Popover, button: HTMLElement, panel: HTMLElement, shown: boolean}[]} */
  const popovers = [
    { name: 'tasks', button: backgroundPill, panel: popover.el, shown: false },
    { name: 'mcp', button: mcpButton, panel: mcpPanel.el, shown: false },
    { name: 'terminal', button: terminal, panel: terminalPopover.el, shown: false },
    { name: 'compact', button: compactButton, panel: compactPopover.el, shown: false },
  ];
  for (const entry of popovers) {
    entry.button.addEventListener('click', () => onPopover(entry.shown ? null : entry.name));
  }

  /**
   * @param {import('../lib/store.js').Popover} name
   * @param {boolean} shown
   */
  function setShown(name, shown) {
    const entry = popovers.find((candidate) => candidate.name === name);
    if (entry && entry.shown !== shown) {
      entry.shown = shown;
      entry.button.setAttribute('aria-expanded', String(shown));
    }
  }

  /** @param {boolean} open */
  function syncElapsedTimer(open) {
    if (open && elapsedTimer === null) {
      elapsedTimer = setInterval(() => popover.update(shownTasks, true, Date.now()), TASK_TICK_MS);
    } else if (!open && elapsedTimer !== null) {
      clearInterval(elapsedTimer);
      elapsedTimer = null;
    }
  }

  /** @param {PointerEvent} event */
  function closeOnOutside(event) {
    const { target } = event;
    if (!(target instanceof Node)) {
      return;
    }
    const outside = popovers.some(
      (entry) => entry.shown && !entry.panel.contains(target) && !entry.button.contains(target),
    );
    if (outside) {
      onPopover(null);
    }
  }

  /** @param {boolean} wasOpen */
  function syncOutsideListener(wasOpen) {
    const isOpen = popovers.some((entry) => entry.shown);
    if (isOpen && !wasOpen) {
      document.addEventListener('pointerdown', closeOnOutside, true);
    } else if (!isOpen && wasOpen) {
      document.removeEventListener('pointerdown', closeOnOutside, true);
    }
  }

  return {
    el: root,
    /** @param {AppState} state */
    update(state) {
      const { route } = state;
      const summary = openSummary(state);
      sessionId = route.view === 'session' ? route.id : '';
      live = summary !== undefined && summary.status !== 'failed';
      draft = route.view === 'draft';

      let heading = productName(currentTheme(state));
      let pillText = '';
      let cwd = null;
      let named = false;
      if (route.view === 'draft') {
        heading = 'New session';
        cwd = newSessionCwd(state);
      } else if (route.view === 'session') {
        const past = state.past.items.find((item) => item.id === route.id);
        const known = summary?.title ?? past?.title;
        named = known !== undefined;
        heading = known ?? 'Session';
        pillText = summary ? STATUS_LABELS[summary.status] : 'Read-only';
        cwd = openCwd(state);
      }
      titleEditor.update({
        shown: oneLine(revealInvisible(heading), TITLE_MAX_CHARS),
        title: heading,
        canRename: named,
        editing: named && state.ui.renameId === sessionId,
        maxChars: state.info?.limits.maxTitleChars ?? TITLE_MAX_CHARS,
      });
      const busyElsewhere = summary?.status === 'background';
      pill.hidden = pillText === '' || busyElsewhere;
      pill.textContent = pillText;
      pill.className = `pill pill-${summary?.status ?? 'readonly'}`;
      const queued = summary?.queued ?? 0;
      queuedPill.hidden = queued === 0;
      queuedPill.textContent = queuedLabel(queued);

      const taskCount = summary?.backgroundTasks ?? 0;
      backgroundPill.hidden = taskCount === 0;
      setChildren(backgroundLabelNode, backgroundLabel(taskCount));
      shownTasks = route.view === 'session' ? (state.tasks[route.id] ?? []) : [];
      const wasOutsideListening = popovers.some((entry) => entry.shown);
      const open = state.ui.popover === 'tasks' && taskCount > 0;
      setShown('tasks', open);
      popover.update(shownTasks, open, Date.now());
      syncElapsedTimer(open);

      const servers = route.view === 'session' && live ? (state.mcp[route.id] ?? []) : [];
      const mcpState = mcpSummary(servers);
      const showMcp = servers.length > 0;
      const mcpShown = state.ui.popover === 'mcp' && showMcp;
      setShown('mcp', mcpShown);
      const transcriptId = summary?.sdkSessionId ?? (route.view === 'session' ? route.id : '');
      const command = cwd === null ? '' : (resumeCommand(cwd, transcriptId) ?? '');
      const terminalShown = state.ui.popover === 'terminal' && command !== '';
      setShown('terminal', terminalShown);
      terminal.hidden = command === '';
      terminalPopover.update(command, live, terminalShown);

      const usage = live ? (summary?.context ?? null) : null;
      const offerCompact =
        usage !== null && !usage.autoCompact && usage.percentage >= CONTEXT_WARN_PERCENT;
      const compactShown = state.ui.popover === 'compact' && offerCompact;
      setShown('compact', compactShown);
      compactButton.hidden = !offerCompact;
      compactButton.disabled = isBusy(summary);
      compactButton.title = compactButton.disabled
        ? 'Compact once the turn ends'
        : 'Compact the conversation to free context';
      compactPopover.update(usage === null ? '' : contextLabel(usage), compactShown);
      syncOutsideListener(wasOutsideListening);
      mcpButton.hidden = !showMcp;
      mcpDot.className = `mcp-dot mcp-${mcpState.tone}`;
      mcpLabel.textContent = `: ${mcpState.label}`;
      mcpPanel.update(sessionId, servers, mcpShown, mcpState.label);

      project.hidden = cwd === null;
      project.title = cwd ?? '';
      const label = cwd === null ? '' : projectLabel(state, cwd);
      const nextProjectKey = `${cwd}|${label}`;
      if (nextProjectKey !== projectKey) {
        projectKey = nextProjectKey;
        setChildren(project, cwd === null ? null : [icon('folder', ICON_SMALL), label]);
      }

      const current = live ? (summary?.gitBranch ?? null) : null;
      const recorded = live ? (summary?.resumedFromBranch ?? null) : null;
      const moved = current !== null && recorded !== null && recorded !== current;
      const nextBranchKey = `${current}|${moved ? recorded : ''}`;
      if (nextBranchKey !== branchKey) {
        branchKey = nextBranchKey;
        branch.hidden = current === null;
        branch.title = current ?? '';
        setChildren(
          branch,
          current === null ? null : [icon('branch', ICON_SMALL), oneLine(revealInvisible(current))],
        );
        branchWarning.hidden = !moved;
        branchWarning.title = moved
          ? `This session last ran on ${recorded}, the folder is now on ${current}`
          : '';
        setChildren(branchWarning, moved ? `was on ${oneLine(revealInvisible(recorded))}` : null);
      }

      const failed = summary?.status === 'failed';
      const liveMode = summary && live ? summary.permissionMode : undefined;
      modeSelect.el.hidden = route.view === 'home' || failed;
      modeSelect.update(state.info?.permissionModes ?? [], liveMode ?? state.draftMode);
      const { models, model, effort } = picksOf(state, live, draft);
      modelSelect.el.hidden = models.length === 0 || model === null;
      const efforts =
        model === null || effort === null ? null : effortChoices(models, model, effort);
      effortSelect.el.hidden = efforts === null || efforts.choices.length === 0;
      if (model !== null && models.length > 0) {
        const { choices, value } = modelChoices(models, model);
        modelSelect.update(choices, value);
      }
      if (efforts !== null && efforts.choices.length > 0) {
        effortSelect.update(efforts.choices, efforts.value);
      }
      contextMeter.hidden = usage === null;
      if (usage !== null) {
        const label = contextLabel(usage);
        contextMeter.value = Math.min(usage.percentage, CONTEXT_FULL_PERCENT);
        contextMeter.title = label;
        contextMeter.setAttribute('aria-label', label);
        contextMeter.dataset.level = contextLevel(usage.percentage);
      }
      const spent = summary?.costUsd ?? null;
      costLabel.hidden = spent === null;
      costLabel.textContent = spent === null ? '' : cost(spent);
      resume.hidden = summary?.status !== 'failed';
      close.hidden = summary === undefined;
      activityOpen = state.ui.activityOpen;
      activityToggle.hidden = summary === undefined;
      activityToggle.setAttribute('aria-pressed', String(activityOpen));

      bell.hidden = state.notify === 'unsupported';
      bell.disabled = state.notify === 'denied';
      bell.title =
        state.notify === 'denied'
          ? 'Notifications are blocked in the browser'
          : 'Toggle notifications';
      if (bellKey !== state.notify) {
        bellKey = state.notify;
        setChildren(bell, icon(state.notify === 'on' ? 'bell' : 'bell-off', ICON_LARGE));
      }
      bell.setAttribute('aria-pressed', String(state.notify === 'on'));
    },
  };
}

/**
 * @param {AppState} state
 * @param {string} cwd
 * @returns {string}
 */
function projectLabel(state, cwd) {
  return projectLabels([...knownDirectories(state), cwd]).get(cwd) ?? projectName(cwd);
}
