export function createRecordingLogger() {
  /** @type {string[]} every line, as "level message" */
  const lines = [];
  /** @type {string[]} the messages of the warn lines, without the level */
  const warnings = [];
  const record = (/** @type {string} */ level) => (/** @type {string} */ message) => {
    lines.push(`${level} ${message}`);
    if (level === 'warn') {
      warnings.push(message);
    }
  };
  return {
    lines,
    warnings,
    log: {
      debug: record('debug'),
      info: record('info'),
      warn: record('warn'),
      error: record('error'),
    },
  };
}
