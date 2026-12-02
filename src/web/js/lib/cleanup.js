import { CLEANUP_AGE_DAYS, CLEANUP_DEFAULT_DAYS, DELETE_CONFIRM_WORD } from '../constants.js';

/** @typedef {import('../../../protocol.js').CleanupBody} CleanupBody */
/** @typedef {'archive'|'delete'} CleanupAction */
/**
 * @typedef {object} CleanupForm
 * @property {'project'|'all'} scope
 * @property {number} days      0 means every past session
 * @property {CleanupAction} action
 * @property {boolean} includeArchived  only meaningful for delete
 */
/** @typedef {{status: 'loading'}|{status: 'ready', count: number}|{status: 'error', message: string}} Preview */

/** Text before, around and after the code span of the delete warning. */
export const DELETE_WARNING = [
  'This permanently removes the transcript from ~/.claude/projects. It also disappears from ',
  'claude --resume',
  ". This can't be undone.",
];

/**
 * @param {number} count
 * @param {string} noun
 * @returns {string}
 */
function plural(count, noun) {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

/**
 * @param {number} count
 * @param {number} cap most sessions one call acts on, so a count equal to it may be partial
 * @returns {string}
 */
function sessions(count, cap) {
  return count >= cap ? `${count}+ sessions` : plural(count, 'session');
}

/** @returns {{days: number, label: string}[]} */
export function agePresets() {
  return [
    ...CLEANUP_AGE_DAYS.map((days) => ({ days, label: `Older than ${plural(days, 'day')}` })),
    { days: 0, label: 'Everything' },
  ];
}

/**
 * @param {string|null} cwd project the dialog was opened for, null when there is none
 * @returns {CleanupForm}
 */
export function initialForm(cwd) {
  return {
    scope: cwd === null ? 'all' : 'project',
    days: CLEANUP_DEFAULT_DAYS,
    action: 'archive',
    includeArchived: false,
  };
}

/**
 * @param {CleanupForm} form
 * @param {string|null} cwd
 * @param {boolean} dryRun
 * @returns {CleanupBody}
 */
export function cleanupBody(form, cwd, dryRun) {
  return {
    action: form.action,
    olderThanDays: form.days,
    ...(form.scope === 'project' && cwd !== null ? { cwd } : {}),
    ...(form.action === 'delete' && form.includeArchived ? { includeArchived: true } : {}),
    ...(dryRun ? { dryRun: true } : {}),
  };
}

/**
 * @param {Preview} preview
 * @param {CleanupAction} action
 * @param {number} cap
 * @returns {string}
 */
export function previewText(preview, action, cap) {
  if (preview.status === 'loading') {
    return 'Counting sessions…';
  }
  if (preview.status === 'error') {
    return preview.message;
  }
  if (preview.count === 0) {
    return 'No sessions match';
  }
  const verb = action === 'archive' ? 'archived' : 'deleted permanently';
  return `${sessions(preview.count, cap)} will be ${verb}`;
}

/**
 * @param {Preview} preview
 * @param {CleanupAction} action
 * @param {number} cap
 * @returns {string}
 */
export function confirmLabel(preview, action, cap) {
  const verb = action === 'archive' ? 'Archive' : 'Delete';
  return preview.status === 'ready' && preview.count > 0
    ? `${verb} ${sessions(preview.count, cap)}`
    : verb;
}

/**
 * @param {Preview} preview
 * @param {CleanupAction} action
 * @returns {boolean} whether the user has to type to confirm
 */
export function needsTyping(preview, action) {
  return action === 'delete' && preview.status === 'ready' && preview.count > 0;
}

/**
 * @param {number} count
 * @returns {string}
 */
export function typingPrompt(count) {
  return `Type ${count} or ${DELETE_CONFIRM_WORD} to confirm`;
}

/**
 * @param {string} typed
 * @param {number} count
 * @returns {boolean}
 */
function confirmationMatches(typed, count) {
  const word = typed.trim().toLowerCase();
  return word === DELETE_CONFIRM_WORD || word === String(count);
}

/**
 * @param {object} input
 * @param {Preview} input.preview
 * @param {CleanupAction} input.action
 * @param {string} input.typed
 * @returns {boolean}
 */
export function canConfirm({ preview, action, typed }) {
  if (preview.status !== 'ready' || preview.count === 0) {
    return false;
  }
  return action === 'archive' || confirmationMatches(typed, preview.count);
}

/**
 * @param {CleanupAction} action
 * @param {number} count
 * @param {number} cap
 * @returns {string}
 */
export function resultText(action, count, cap) {
  if (count === 0) {
    return 'No sessions matched';
  }
  const done = `${action === 'archive' ? 'Archived' : 'Deleted'} ${plural(count, 'session')}`;
  return count >= cap ? `${done}. There may be more, run Clean up again` : done;
}
