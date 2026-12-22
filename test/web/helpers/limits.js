/** @typedef {import('../../../src/protocol.js').ServerLimits} ServerLimits */

/** @type {ServerLimits} */
export const LIMITS = {
  maxPromptChars: 1000,
  maxSessions: 16,
  maxImages: 4,
  maxImageBytes: 5 * 1024 * 1024,
  imageMediaTypes: ['image/png', 'image/jpeg', 'image/gif', 'image/webp'],
  traceMaxEntries: 500,
  cleanupMaxSessions: 1000,
  maxTitleChars: 80,
  maxAnswerChars: 4000,
  maxFeedbackChars: 2000,
  historyMaxLimit: 100,
  recentMs: 120_000,
  maxFiles: 4,
  maxFileBytes: 256 * 1024,
  fileExtensions: ['.json', '.yaml', '.yml', '.toml', '.csv', '.md', '.txt'],
};
