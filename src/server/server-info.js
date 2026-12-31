import {
  CLEANUP_MAX_SESSIONS,
  FILE_EXTENSIONS,
  HISTORY_MAX_LIMIT,
  MAX_ANSWER_CHARS,
  MAX_DENY_MESSAGE,
  MAX_FILE_BYTES,
  MAX_FILES,
  MAX_IMAGE_BYTES,
  MAX_IMAGES,
  MAX_PROMPT_CHARS,
  MAX_SESSIONS,
  RECENT_MS,
  TITLE_MAX_CHARS,
  TRACE_MAX_ENTRIES,
} from './constants.js';
import { IMAGE_MEDIA_TYPES } from './images.js';

/** @type {import('../protocol.js').ServerInfo['limits']} */
const LIMITS = {
  maxPromptChars: MAX_PROMPT_CHARS,
  maxSessions: MAX_SESSIONS,
  maxImages: MAX_IMAGES,
  maxImageBytes: MAX_IMAGE_BYTES,
  imageMediaTypes: IMAGE_MEDIA_TYPES,
  maxFiles: MAX_FILES,
  maxFileBytes: MAX_FILE_BYTES,
  fileExtensions: FILE_EXTENSIONS,
  traceMaxEntries: TRACE_MAX_ENTRIES,
  cleanupMaxSessions: CLEANUP_MAX_SESSIONS,
  maxTitleChars: TITLE_MAX_CHARS,
  maxAnswerChars: MAX_ANSWER_CHARS,
  maxFeedbackChars: MAX_DENY_MESSAGE,
  historyMaxLimit: HISTORY_MAX_LIMIT,
  recentMs: RECENT_MS,
};

/**
 * @param {object} deps
 * @param {import('./config.js').AppConfig} deps.config
 * @param {string} deps.version
 * @param {import('../protocol.js').ThemeInfo[]} deps.themes
 * @param {ReturnType<typeof import('./history.js').createHistory>} deps.history
 * @param {import('../protocol.js').HarnessInfo[]} deps.harnesses
 * @returns {() => Promise<import('../protocol.js').ServerInfo>}
 */
export function createServerInfo({ config, version, themes, history, harnesses }) {
  const favoritePaths = new Set(config.favorites.map((favorite) => favorite.path));
  const fixed = {
    version,
    host: config.host,
    name: config.name,
    remote: config.remote,
    platform: process.platform,
    root: config.root,
    defaultCwd: config.cwd,
    favorites: config.favorites,
    harnesses,
    defaultHarness: config.defaultHarness,
    permissionModes: config.permissionModes,
    defaultPermissionMode: config.permissionMode,
    defaultEffort: config.effort,
    limits: LIMITS,
    themes,
  };
  return async () => ({ ...fixed, projects: await history.recentProjects(favoritePaths) });
}
