import { clampSidebarWidth } from '../sidebar-width.js';

/** @typedef {import('../state.js').AppState} AppState */
/** @typedef {import('../state.js').Action} Action */

/**
 * @param {AppState} state
 * @param {Action} action
 * @returns {AppState}
 */
export function reducePrefs(state, action) {
  switch (action.type) {
    case 'draft/changed':
      return { ...state, drafts: { ...state.drafts, [action.key]: action.text } };
    case 'draft/restored':
      return { ...state, drafts: { ...action.drafts, ...state.drafts } };
    case 'draft/dropped': {
      const dropped = new Set(action.keys);
      const kept = Object.entries(state.drafts).filter(([key]) => !dropped.has(key));
      return kept.length === Object.keys(state.drafts).length
        ? state
        : { ...state, drafts: Object.fromEntries(kept) };
    }
    case 'draft/moved': {
      const { [action.from]: text, ...others } = state.drafts;
      return text ? { ...state, drafts: { ...others, [action.to]: text } } : state;
    }
    case 'mode/changed':
      return { ...state, draftMode: action.value };
    case 'harness/changed':
      return { ...state, draftHarness: action.value };
    case 'cwd/changed':
      return { ...state, lastCwd: action.value };
    case 'notify/changed':
      return { ...state, notify: action.value };
    case 'theme/changed':
      return { ...state, theme: action.value };
    case 'folded/changed':
      return { ...state, folded: action.value };
    case 'sidebar/resized': {
      const width = clampSidebarWidth(action.value);
      return width === state.sidebarWidth ? state : { ...state, sidebarWidth: width };
    }
    default:
      return state;
  }
}
