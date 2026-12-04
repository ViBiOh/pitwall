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
  contextLabel,
  contextLevel,
  cost,
  oneLine,
  resumeCommand,
  revealInvisible,
} from '../lib/format.js';
import { mcpSummary } from '../lib/mcp.js';
import { projectLabels, projectName } from '../lib/projects.js';
import { backgroundLabel, queuedLabel } from '../lib/tasks.js';
import { THEMES, THEME_LABELS, productName } from '../lib/theme.js';
import { knownDirectories, newSessionCwd, openCwd } from '../lib/selectors.js';
import { make, setChildren } from './dom.js';
import { icon } from './icons.js';
import { createMcpPanel } from './mcp-panel.js';
import { createModeSelect } from './mode-select.js';
import { createModelSelect } from './model-select.js';
import { createCompactPopover } from './compact-popover.js';
import { createTaskPopover } from './task-popover.js';
import { createSkillsPopover } from './skills-popover.js';
import { createTerminalPopover } from './terminal-popover.js';
import { createTitleEditor } from './title-editor.js';

/** @typedef {import('../lib/store.js').AppState} AppState */
/** @typedef {import('../../../protocol.js').PermissionMode} PermissionMode */

const STATUS_LABELS = {
  idle: 'Idle',
  running: 'Running',
  awaiting: 'Needs you',
  background: 'Idle',
  failed: 'Failed',
};

/**
 * @param {object} deps
 * @param {() => void} deps.onMenu
 * @param {(id: string, mode: PermissionMode) => Promise<PermissionMode|null>} deps.onMode resolves the mode in effect, null on failure
 * @param {(mode: PermissionMode) => void} deps.onDraftMode
 * @param {(id: string, model: string) => Promise<string|null>} deps.onModel resolves the model in effect, null on failure
 * @param {(id: string) => void} deps.onResume
 * @param {(id: string) => void} deps.onClose
 * @param {() => void} deps.onBell
 * @param {(theme: import('../lib/theme.js').Theme) => void} deps.onTheme
 * @param {(open: boolean) => void} deps.onTasks
 * @param {(open: boolean) => void} deps.onMcp
 * @param {(open: boolean) => void} deps.onSkills
 * @param {(sessionId: string) => Promise<import('../../../protocol.js').Skill[]|string>} deps.loadSkills the skills, or why they could not be read
 * @param {(sessionId: string) => void} deps.onRenameStart
 * @param {(sessionId: string, title: string) => Promise<string|null>} deps.onRename the server's complaint, else null once renamed
 * @param {() => void} deps.onRenameEnd
 * @param {(open: boolean) => void} deps.onActivity
 * @param {(open: boolean) => void} deps.onTerminal
 * @param {(open: boolean) => void} deps.onCompactOpen
 * @param {(id: string) => void} deps.onCompact sends the compaction request to the session
 * @param {Pick<import('./app.js').Actions, 'reconnectMcp'|'setMcpEnabled'|'startMcpAuth'|'finishMcpAuth'>} deps.mcp
 */
export function createHeader({
  onMenu,
  onMode,
  onDraftMode,
  onModel,
  onResume,
  onClose,
  onBell,
  onTheme,
  onTasks,
  onMcp,
  onSkills,
  loadSkills,
  onRenameStart,
  onRename,
  onRenameEnd,
  onActivity,
  onTerminal,
  onCompactOpen,
  onCompact,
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
  const popover = createTaskPopover();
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
  const skillsButton = make(
    'button',
    {
      type: 'button',
      class: 'pill pill-skills',
      'aria-haspopup': 'dialog',
      'aria-expanded': 'false',
      hidden: true,
    },
    'Skills',
  );
  const skillsPopover = createSkillsPopover({ onLoad: loadSkills });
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
      title: 'Activity',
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
  const themeSelect = /** @type {HTMLSelectElement} */ (
    make(
      'select',
      { class: 'theme-select', name: 'theme', 'aria-label': 'Theme', title: 'Theme' },
      THEMES.map((theme) => make('option', { value: theme }, THEME_LABELS[theme])),
    )
  );
  themeSelect.addEventListener('change', () =>
    onTheme(/** @type {import('../lib/theme.js').Theme} */ (themeSelect.value)),
  );
  const bell = /** @type {HTMLButtonElement} */ (
    make('button', { type: 'button', class: 'icon-button', 'aria-label': 'Notifications' })
  );

  let sessionId = '';
  let live = false;
  let tasksOpen = false;
  let mcpOpen = false;
  let skillsOpen = false;
  let terminalOpen = false;
  let compactOpen = false;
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
        const effective = await onMode(sessionId, mode);
        return effective === null ? null : { mode: effective };
      }
      onDraftMode(mode);
      return { mode };
    },
  });
  const modelSelect = createModelSelect({ onChange: (model) => onModel(sessionId, model) });
  menu.addEventListener('click', () => onMenu());
  backgroundPill.addEventListener('click', () => onTasks(!tasksOpen));
  mcpButton.addEventListener('click', () => onMcp(!mcpOpen));
  skillsButton.addEventListener('click', () => onSkills(!skillsOpen));
  terminal.addEventListener('click', () => onTerminal(!terminalOpen));
  compactButton.addEventListener('click', () => onCompactOpen(!compactOpen));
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
    skillsButton,
    make('span', { class: 'spacer' }),
    modelSelect.el,
    modeSelect.el,
    contextMeter,
    compactButton,
    costLabel,
    resume,
    terminal,
    activityToggle,
    close,
    bell,
    themeSelect,
    popover.el,
    mcpPanel.el,
    skillsPopover.el,
    terminalPopover.el,
    compactPopover.el,
  );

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
    if (tasksOpen && !popover.el.contains(target) && !backgroundPill.contains(target)) {
      onTasks(false);
    }
    if (mcpOpen && !mcpPanel.el.contains(target) && !mcpButton.contains(target)) {
      onMcp(false);
    }
    if (skillsOpen && !skillsPopover.el.contains(target) && !skillsButton.contains(target)) {
      onSkills(false);
    }
    if (terminalOpen && !terminalPopover.el.contains(target) && !terminal.contains(target)) {
      onTerminal(false);
    }
    if (compactOpen && !compactPopover.el.contains(target) && !compactButton.contains(target)) {
      onCompactOpen(false);
    }
  }

  /** @param {boolean} wasOpen */
  function syncOutsideListener(wasOpen) {
    const isOpen = tasksOpen || mcpOpen || skillsOpen || terminalOpen || compactOpen;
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
      const summary =
        route.view === 'session'
          ? state.sessions.find((session) => session.id === route.id)
          : undefined;
      sessionId = route.view === 'session' ? route.id : '';
      live = summary !== undefined && summary.status !== 'failed';

      let heading = productName(state.theme);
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
      const wasOutsideListening = tasksOpen || mcpOpen || skillsOpen || terminalOpen || compactOpen;
      const open = state.ui.tasksOpen && taskCount > 0;
      if (open !== tasksOpen) {
        tasksOpen = open;
        backgroundPill.setAttribute('aria-expanded', String(open));
      }
      popover.update(shownTasks, open, Date.now());
      syncElapsedTimer(open);

      const servers = route.view === 'session' && live ? (state.mcp[route.id] ?? []) : [];
      const mcpState = mcpSummary(servers);
      const showMcp = servers.length > 0;
      const mcpShown = state.ui.mcpOpen && showMcp;
      if (mcpShown !== mcpOpen) {
        mcpOpen = mcpShown;
        mcpButton.setAttribute('aria-expanded', String(mcpShown));
      }
      const showSkills = route.view === 'session' && live;
      const skillsShown = state.ui.skillsOpen && showSkills;
      if (skillsShown !== skillsOpen) {
        skillsOpen = skillsShown;
        skillsButton.setAttribute('aria-expanded', String(skillsShown));
      }
      const transcriptId = summary?.sdkSessionId ?? (route.view === 'session' ? route.id : '');
      const command = cwd === null ? '' : (resumeCommand(cwd, transcriptId) ?? '');
      const terminalShown = state.ui.terminalOpen && command !== '';
      if (terminalShown !== terminalOpen) {
        terminalOpen = terminalShown;
        terminal.setAttribute('aria-expanded', String(terminalShown));
      }
      terminal.hidden = command === '';
      terminalPopover.update(command, live, terminalShown);

      const usage = live ? (summary?.context ?? null) : null;
      const offerCompact =
        usage !== null && !usage.autoCompact && usage.percentage >= CONTEXT_WARN_PERCENT;
      const compactShown = state.ui.compactOpen && offerCompact;
      if (compactShown !== compactOpen) {
        compactOpen = compactShown;
        compactButton.setAttribute('aria-expanded', String(compactShown));
      }
      compactButton.hidden = !offerCompact;
      compactButton.disabled = summary?.status === 'running' || summary?.status === 'awaiting';
      compactButton.title = compactButton.disabled
        ? 'Compact once the turn ends'
        : 'Compact the conversation to free context';
      compactPopover.update(usage === null ? '' : contextLabel(usage), compactShown);
      syncOutsideListener(wasOutsideListening);
      mcpButton.hidden = !showMcp;
      mcpDot.className = `mcp-dot mcp-${mcpState.tone}`;
      mcpLabel.textContent = `: ${mcpState.label}`;
      mcpPanel.update(sessionId, servers, mcpShown, mcpState.label);
      skillsButton.hidden = !showSkills;
      skillsPopover.update(sessionId, skillsShown);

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
      const models = live ? (state.models[sessionId] ?? []) : [];
      const model = live ? (summary?.model ?? null) : null;
      modelSelect.el.hidden = models.length === 0 || model === null;
      if (model !== null && models.length > 0) {
        modelSelect.update(models, model);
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

      themeSelect.value = state.theme;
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
