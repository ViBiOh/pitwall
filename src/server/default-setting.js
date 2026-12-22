import { KEY_PREVIEW_CHARS } from './constants.js';
import { errorMessage } from './errors.js';

/**
 * Reads one setting as Claude Code resolves it and falls back, with a warning, whenever it is
 * missing in a way that matters: unreadable, unknown or refused.
 * @template Value
 * @param {object} options
 * @param {() => Promise<unknown>} options.read the raw setting, undefined when nothing is configured
 * @param {(raw: unknown) => Value | undefined} options.parse
 * @param {Value} options.fallback
 * @param {(value: Value) => string | null} [options.refuse] a warning when the value must not be used
 * @param {string} options.setting the key in the settings files
 * @param {string} options.label what the value is, as in "default <label> <value>"
 * @param {string} options.unknownKind
 * @param {string} options.fallbackText how the fallback reads in the warning about unreadable settings
 * @param {{info: (message: string) => void, warn: (message: string) => void}} options.log
 * @returns {Promise<Value>}
 */
export async function resolveDefaultSetting({
  read,
  parse,
  fallback,
  refuse = () => null,
  setting,
  label,
  unknownKind,
  fallbackText,
  log,
}) {
  /** @type {unknown} */
  let wanted;
  try {
    wanted = await read();
  } catch (err) {
    log.warn(
      `could not read the Claude Code settings (${errorMessage(err)}); using ${fallbackText}`,
    );
    return fallback;
  }
  if (wanted === undefined) {
    return fallback;
  }
  const value = parse(wanted);
  if (value === undefined) {
    log.warn(
      `ignoring ${setting} "${String(wanted).slice(0, KEY_PREVIEW_CHARS)}" in the Claude Code settings: unknown ${unknownKind}`,
    );
    return fallback;
  }
  const refusal = refuse(value);
  if (refusal !== null) {
    log.warn(refusal);
    return fallback;
  }
  log.info(`default ${label} ${value} from the Claude Code settings`);
  return value;
}
