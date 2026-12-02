import { homedir } from 'node:os';

/** @param {Record<string, string | undefined>} env */
export const homeDir = (env) => env.HOME || homedir();
