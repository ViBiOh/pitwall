import { DomainError } from '../../src/server/errors.js';

/**
 * @param {DomainError['code']} code
 * @returns {(err: unknown) => boolean}
 */
export const isDomainError = (code) => (err) => err instanceof DomainError && err.code === code;
