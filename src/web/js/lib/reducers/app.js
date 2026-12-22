import { PROTOCOL_VERSION } from '../../constants.js';
import { dropAll, initialState, KEPT_ON_RESET } from '../state.js';

/** @typedef {import('../state.js').AppState} AppState */
/** @typedef {import('../state.js').Action} Action */

/**
 * @param {AppState} state
 * @param {Action} action
 * @returns {AppState}
 */
export function reduceApp(state, action) {
  switch (action.type) {
    case 'boot/login':
      return { ...state, boot: 'login', loginError: action.error };
    case 'app/reset':
      return {
        ...initialState,
        ...Object.fromEntries(KEPT_ON_RESET.map((key) => [key, state[key]])),
        boot: 'login',
        loginError: action.error,
      };
    case 'boot/ready':
      return { ...state, boot: 'ready', loginError: null };
    case 'info/loaded': {
      const { info, preferredMode } = action;
      const preferred = info.permissionModes.find((mode) => mode === preferredMode);
      return {
        ...state,
        info,
        pageVersion: info.version,
        draftMode: preferred ?? info.defaultPermissionMode,
      };
    }
    case 'info/refreshed':
      return { ...state, info: action.info };
    case 'name/restored':
      return { ...state, lastName: action.value };
    case 'connection/changed':
      return { ...state, connection: action.value };
    case 'stream/hello': {
      const outdated =
        action.protocol !== PROTOCOL_VERSION ||
        (state.pageVersion !== null && action.version !== state.pageVersion);
      if (state.bootId !== null && state.bootId !== action.bootId) {
        return { ...dropAll(state), outdated, bootId: action.bootId, replayed: null };
      }
      // A hello opens every stream, before its replay
      return {
        ...state,
        outdated,
        bootId: action.bootId,
        replayed: null,
        trace: initialState.trace,
      };
    }
    default:
      return state;
  }
}
