import { join } from 'node:path';

export const SOCKET_FILE_NAME = 'tunnel.sock';

/**
 * @param {string} stateDir
 * @returns {{token: string, log: string, pid: string, loginCodes: string, liveList: string, socket: string}}
 */
export const statePaths = (stateDir) => ({
  token: join(stateDir, 'token'),
  log: join(stateDir, 'pitwall.log'),
  pid: join(stateDir, 'pitwall.pid'),
  loginCodes: join(stateDir, 'logins'),
  liveList: join(stateDir, 'live-sessions.json'),
  socket: join(stateDir, SOCKET_FILE_NAME),
});
