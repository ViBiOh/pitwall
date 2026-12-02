import { SECRET_MIN_CHARS, SECRET_NAME_RE, SECRET_PATTERNS } from './constants.js';

export const REDACTED = '[redacted]';

/**
 * @param {Record<string, string | undefined>} env
 * @returns {string[]} the values of the variables whose names say they hold a credential
 */
export function secretValuesOf(env) {
  return Object.entries(env).flatMap(([name, value]) =>
    SECRET_NAME_RE.test(name) && value !== undefined && value.length >= SECRET_MIN_CHARS
      ? [value]
      : [],
  );
}

/**
 * @param {string[]} secrets exact values to replace
 * @returns {(text: string) => string}
 */
export function createScrubber(secrets) {
  const exact = [...new Set(secrets)].filter((secret) => secret !== '');
  return (text) => {
    let result = exact.reduce((acc, secret) => acc.replaceAll(secret, REDACTED), text);
    for (const pattern of SECRET_PATTERNS) {
      result = result.replace(pattern, REDACTED);
    }
    return result;
  };
}
