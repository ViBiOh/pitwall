import {
  ICON_LARGE,
  ICON_SMALL,
  ICON_XLARGE,
  TASK_TICK_MS,
  TITLE_DISPLAY_CHARS,
} from '../constants.js';
import {
  STATUS_LABELS,
  contextLabel,
  cost,
  meterLevel,
  oneLine,
  revealInvisible,
} from '../lib/format.js';
import { mcpSummary } from '../lib/mcp.js';
import { effortChoices, modelChoices } from '../lib/models.js';
import { projectLabels, projectName } from '../lib/projects.js';
import { backgroundLabel, queuedLabel } from '../lib/tasks.js';
import { currentTheme, productName } from '../lib/theme.js';
import {
  agentLabel,
  contextUsage,
  harnessOf,
  isBusy,
  isLive,
  knownDirectories,
  mcpServers,
  offersCompact,
  openCwd,
  openSummary,
  popoverShown,
  terminalCommand,
} from '../lib/selectors.js';
import { iconButton } from './buttons.js';
import { make, setChildren } from './dom.js';
import { icon } from './icons.js';
import { meter, setMeter } from './meter.js';
import { KEYS } from './platform.js';
import { dismissOnOutside } from './trap.js';
import { createChoiceSelect, withIcon } from './choice-select.js';
import { createMcpPanel } from './mcp-panel.js';
import { createModeSelect } from './mode-select.js';
import { createCompactPopover } from './compact-popover.js';
import { createTaskPopover } from './task-popover.js';
import { createTerminalPopover } from './terminal-popover.js';
import { createTitleEditor } from './title-editor.js';

/** @typedef {import('../lib/state.js').AppState} AppState */
/** @typedef {import('../../../protocol.js').PermissionMode} PermissionMode */
/** @typedef {import('../../../protocol.js').EffortLevel} EffortLevel */

/**
 * @param {AppState} state
 * @param {boolean} live
 * @returns {{models: import('../../../protocol.js').ModelOption[], model: string|null, effort: EffortLevel|null}}
 */
function picksOf(state, live) {
  const summary = openSummary(state);
  if (!live || summary === undefined) {
    return { models: [], model: null, effort: null };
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
 * @param {(id: string, harness: string) => Promise<string|null>} deps.onHarness resolves the harness in effect, null on failure
 * @param {(id: string, model: string) => Promise<{model: string}|null>} deps.onModel resolves the model in effect, null on failure
 * @param {(id: string, effort: EffortLevel) => Promise<{effort: EffortLevel}|null>} deps.onEffort resolves the level in effect, null on failure
 * @param {(id: string) => void} deps.onResume
 * @param {(id: string) => void} deps.onClose
 * @param {() => void} deps.onBell
 * @param {(popover: import('../lib/state.js').Popover|null) => void} deps.onPopover
 * @param {(sessionId: string) => void} deps.onRenameStart
 * @param {(sessionId: string, title: string) => Promise<string|null>} deps.onRename the server's complaint, else null once renamed
 * @param {() => void} deps.onRenameEnd
 * @param {(open: boolean) => void} deps.onActivity
 * @param {(id: string) => void} deps.onCompact sends the compaction request to the session
 * @param {(id: string, taskId: string) => Promise<boolean>} deps.onStopTask false when it failed
 * @param {Pick<import('./app.js').Actions, 'reconnectMcp'|'setMcpEnabled'|'startMcpAuth'|'finishMcpAuth'|'signOutMcp'>} deps.mcp
 */
export function createHeader({
  onMenu,
  onMode,
  onDraftMode,
  onHarness,
  onModel,
  onEffort,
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
  const menu = iconButton({
    icon: 'menu',
    size: ICON_XLARGE,
    label: 'Open menu',
    className: 'menu-button',
  });
  const titleEditor = createTitleEditor({
    onStart: () => onRenameStart(sessionId),
    onSave: (title) => onRename(sessionId, title),
    onCancel: () => onRenameEnd(),
  });
  const project = make('span', { class: 'topbar-project', hidden: true });
  const branch = make('span', { class: 'topbar-project topbar-branch', hidden: true });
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
  const taskPopover = createTaskPopover({ onStop: (taskId) => onStopTask(sessionId, taskId) });
  const mcpDot = make('span', { class: 'mcp-dot tone-none', 'aria-hidden': 'true' });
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
    onSignOut: (name) => mcp.signOutMcp(sessionId, name),
  });
  const contextMeter = meter({ className: 'context-meter', hidden: true });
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
  const close = iconButton({
    icon: 'x',
    label: 'Close session',
    attributes: { hidden: true },
  });
  const activityToggle = iconButton({
    icon: 'activity',
    label: 'Activity',
    shortcut: KEYS.activity,
    className: 'activity-toggle',
    attributes: { 'aria-pressed': 'false', hidden: true },
  });
  const terminal = iconButton({
    icon: 'terminal',
    label: 'Open in a terminal',
    attributes: { 'aria-haspopup': 'dialog', 'aria-expanded': 'false', hidden: true },
  });
  const terminalPopover = createTerminalPopover();
  const bell = iconButton({ icon: 'bell-off', label: 'Notifications' });

  let sessionId = '';
  let live = false;
  let activityOpen = false;
  let bellKey = '';
  let projectKey = '';
  /** @type {string | null} */
  let shownBranch = null;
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
  const harnessSelect = createChoiceSelect({
    name: 'Harness',
    className: 'harness-select',
    onChange: (harness) => onHarness(sessionId, harness),
  });
  const modelSelect = createChoiceSelect({
    name: 'Model',
    className: 'model-select',
    onChange: async (model) => (await onModel(sessionId, model))?.model ?? null,
  });
  const effortSelect = createChoiceSelect({
    name: 'Effort',
    className: 'effort-select',
    onChange: async (value) => {
      // The select only offers the levels the server listed
      const level = /** @type {EffortLevel} */ (value);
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
      make('div', { class: 'topbar-meta' }, project, branch),
    ),
    pill,
    queuedPill,
    backgroundPill,
    mcpButton,
    make('span', { class: 'spacer' }),
    withIcon('harness', harnessSelect.el),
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
    taskPopover.el,
    mcpPanel.el,
    terminalPopover.el,
    compactPopover.el,
  );

  /** @type {{name: import('../lib/state.js').Popover, button: HTMLElement, panel: HTMLElement, shown: boolean}[]} */
  const popovers = [
    { name: 'tasks', button: backgroundPill, panel: taskPopover.el, shown: false },
    { name: 'mcp', button: mcpButton, panel: mcpPanel.el, shown: false },
    { name: 'terminal', button: terminal, panel: terminalPopover.el, shown: false },
    { name: 'compact', button: compactButton, panel: compactPopover.el, shown: false },
  ];
  for (const entry of popovers) {
    entry.button.addEventListener('click', () => onPopover(entry.shown ? null : entry.name));
  }

  /**
   * @param {import('../lib/state.js').Popover} name
   * @param {boolean} shown
   */
  function setShown(name, shown) {
    const entry = popovers.find((candidate) => candidate.name === name);
    if (entry && entry.shown !== shown) {
      // Runs before the panel hides, while it still holds the focus
      if (!shown && entry.panel.contains(document.activeElement)) {
        entry.button.focus();
      }
      entry.shown = shown;
      entry.button.setAttribute('aria-expanded', String(shown));
    }
  }

  /** @param {boolean} open */
  function syncElapsedTimer(open) {
    if (open && elapsedTimer === null) {
      elapsedTimer = setInterval(
        () => taskPopover.update({ open: true, tasks: shownTasks, now: Date.now() }),
        TASK_TICK_MS,
      );
    } else if (!open && elapsedTimer !== null) {
      clearInterval(elapsedTimer);
      elapsedTimer = null;
    }
  }

  const outside = dismissOnOutside({
    panels: () =>
      popovers.filter((entry) => entry.shown).flatMap((entry) => [entry.panel, entry.button]),
    onDismiss: () => onPopover(null),
    capture: true,
  });

  function syncOutsideListener() {
    if (popovers.some((entry) => entry.shown)) {
      outside.arm();
    } else {
      outside.disarm();
    }
  }

  return {
    el: root,
    /** @param {AppState} state */
    update(state) {
      const { route } = state;
      const summary = openSummary(state);
      sessionId = route.view === 'session' ? route.id : '';
      live = isLive(state);

      let heading = productName(currentTheme(state));
      let pillText = '';
      let cwd = null;
      let named = false;
      if (route.view === 'session') {
        const past = state.past.items.find((item) => item.id === route.id);
        const known = summary?.title ?? past?.title;
        named = known !== undefined;
        heading = known ?? 'Session';
        pillText = summary ? STATUS_LABELS[summary.status] : 'Read-only';
        cwd = openCwd(state);
      }
      const canRename = named && state.info !== null;
      titleEditor.update({
        shown: oneLine(revealInvisible(heading), TITLE_DISPLAY_CHARS),
        title: heading,
        canRename,
        editing: canRename && state.ui.renameId === sessionId,
        maxChars: state.info?.limits.maxTitleChars ?? 0,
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
      const open = popoverShown(state, 'tasks');
      setShown('tasks', open);
      taskPopover.update({ open, tasks: shownTasks, now: Date.now() });
      syncElapsedTimer(open);

      const servers = mcpServers(state);
      const mcpState = mcpSummary(servers);
      const showMcp = servers.length > 0;
      const mcpShown = popoverShown(state, 'mcp');
      setShown('mcp', mcpShown);
      const command = terminalCommand(state);
      const terminalShown = popoverShown(state, 'terminal');
      setShown('terminal', terminalShown);
      terminal.hidden = command === '';
      const terminalTitle = `Open in ${agentLabel(state, summary)}`;
      terminal.setAttribute('aria-label', terminalTitle);
      terminal.title = terminalTitle;
      terminalPopover.update({ open: terminalShown, command, live, title: terminalTitle });

      const usage = contextUsage(state);
      const offerCompact = offersCompact(state);
      const compactShown = popoverShown(state, 'compact');
      setShown('compact', compactShown);
      compactButton.hidden = !offerCompact;
      compactButton.disabled = isBusy(summary);
      compactButton.title = compactButton.disabled
        ? 'Compact once the turn ends'
        : 'Compact the conversation to free context';
      compactPopover.update({
        open: compactShown,
        label: usage === null ? '' : contextLabel(usage),
      });
      syncOutsideListener();
      mcpButton.hidden = !showMcp;
      mcpDot.className = `mcp-dot tone-${mcpState.tone}`;
      mcpLabel.textContent = `: ${mcpState.label}`;
      mcpPanel.update({
        open: mcpShown,
        sessionId,
        servers,
        label: mcpState.label,
        toggle: harnessOf(state, summary)?.mcpToggle !== false,
      });

      project.hidden = cwd === null;
      project.title = cwd ?? '';
      const label = cwd === null ? '' : projectLabel(state, cwd);
      const nextProjectKey = `${cwd}|${label}`;
      if (nextProjectKey !== projectKey) {
        projectKey = nextProjectKey;
        setChildren(project, cwd === null ? null : [icon('folder', ICON_SMALL), label]);
      }

      const gitBranch = live ? (summary?.gitBranch ?? null) : null;
      if (gitBranch !== shownBranch) {
        shownBranch = gitBranch;
        branch.hidden = gitBranch === null;
        branch.title = gitBranch ?? '';
        setChildren(
          branch,
          gitBranch === null
            ? null
            : [icon('branch', ICON_SMALL), oneLine(revealInvisible(gitBranch))],
        );
      }

      const failed = summary?.status === 'failed';
      const liveMode = summary && live ? summary.permissionMode : undefined;
      const harness = live ? harnessOf(state, summary) : null;
      modeSelect.el.hidden = route.view === 'home' || failed || harness?.modes === false;
      modeSelect.update(state.info?.permissionModes ?? [], liveMode ?? state.draftMode);
      const harnesses = state.info?.harnesses ?? [];
      harnessSelect.el.hidden = summary === undefined || !live || harnesses.length < 2;
      if (summary !== undefined && live && harnesses.length > 1) {
        harnessSelect.el.disabled = summary.started;
        harnessSelect.update(
          harnesses.map((offered) => ({
            value: offered.id,
            label: offered.label,
            title: summary.started
              ? `Runs on ${offered.label}: the harness is picked before the first message`
              : `Harness: ${offered.label}`,
          })),
          summary.harness,
        );
      }
      const { models, model, effort } = picksOf(state, live);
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
        setMeter(contextMeter, {
          percent: usage.percentage,
          level: meterLevel(usage.percentage),
          label,
        });
        contextMeter.title = label;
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
