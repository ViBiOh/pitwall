/** @typedef {import('../state.js').AppState} AppState */
/** @typedef {import('../state.js').Action} Action */
/** @typedef {import('../state.js').OpenFlag} OpenFlag */

/** @type {Record<OpenFlag, 'drawerOpen'|'helpOpen'|'pickerOpen'|'switcherOpen'|'activityOpen'>} */
const OPEN_FIELDS = {
  drawer: 'drawerOpen',
  help: 'helpOpen',
  picker: 'pickerOpen',
  switcher: 'switcherOpen',
  activity: 'activityOpen',
};

/**
 * @param {AppState} state
 * @param {Action} action
 * @returns {AppState}
 */
export function reduceUi(state, action) {
  switch (action.type) {
    case 'route/changed':
      return {
        ...state,
        route: action.value,
        ui: {
          ...state.ui,
          drawerOpen: false,
          popover: null,
          // A rename asked from the sidebar opens its session first, so it survives that route
          renameId:
            action.value.view === 'session' && action.value.id === state.ui.renameId
              ? state.ui.renameId
              : null,
        },
      };
    case 'ui/open':
      return { ...state, ui: { ...state.ui, [OPEN_FIELDS[action.name]]: action.open } };
    case 'ui/popover':
      return { ...state, ui: { ...state.ui, popover: action.value } };
    case 'ui/rename':
      return { ...state, ui: { ...state.ui, renameId: action.sessionId } };
    case 'ui/dialog':
      return { ...state, ui: { ...state.ui, dialog: action.value } };
    case 'ui/toast':
      return {
        ...state,
        ui: {
          ...state.ui,
          toast: action.message,
          undoId: action.message === null ? null : (action.undoId ?? null),
          forceId: action.message === null ? null : (action.forceId ?? null),
        },
      };
    case 'ui/wake':
      return {
        ...state,
        ui: {
          ...state.ui,
          wake:
            action.reply === null
              ? null
              : { reply: action.reply, count: (state.ui.wake?.count ?? 0) + 1 },
        },
      };
    default:
      return state;
  }
}
