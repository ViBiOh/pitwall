import { MAX_ANSWER_CHARS, PI_DIALOG_MAX_OPTIONS, TITLE_MAX_CHARS } from './constants.js';
import { cleanText } from './text.js';

/** @typedef {Record<string, unknown>} PiRecord */
/** @typedef {{label: string, questions: Record<string, unknown>[], options: string[]}} DialogQuestion */

const ANSWER_YES = 'Yes';
const ANSWER_NO = 'No';

/** @param {unknown} value */
const textOf = (value) => (typeof value === 'string' ? value : '');

/**
 * The question card of a dialog a pi extension opens. Only a select takes its options back, so
 * the free text field is offered for input and editor dialogs only.
 * @param {PiRecord} request an extension_ui_request
 * @returns {DialogQuestion | null} null for a method that is no dialog or a select the card cannot show
 */
export function dialogQuestion(request) {
  const question = cleanText(request.title, MAX_ANSWER_CHARS) || 'A pi extension asks';
  const label = cleanText(request.title, TITLE_MAX_CHARS) || 'pi extension';
  switch (request.method) {
    case 'select': {
      const options = Array.isArray(request.options)
        ? request.options.filter((option) => typeof option === 'string')
        : [];
      if (options.length === 0 || options.length > PI_DIALOG_MAX_OPTIONS) {
        return null;
      }
      return {
        label,
        options,
        questions: [
          { question, options: options.map((option) => ({ label: option })), freeText: false },
        ],
      };
    }
    case 'confirm':
      return {
        label,
        options: [ANSWER_YES, ANSWER_NO],
        questions: [
          {
            question,
            ...(textOf(request.message) !== '' && { detail: textOf(request.message) }),
            options: [{ label: ANSWER_YES }, { label: ANSWER_NO }],
            freeText: false,
          },
        ],
      };
    case 'input':
      return {
        label,
        options: [],
        questions: [
          {
            question,
            options: [],
            ...(textOf(request.placeholder) !== '' && { placeholder: textOf(request.placeholder) }),
          },
        ],
      };
    case 'editor':
      return {
        label,
        options: [],
        questions: [
          {
            question,
            options: [],
            multiline: true,
            ...(textOf(request.prefill) !== '' && { prefill: textOf(request.prefill) }),
          },
        ],
      };
    default:
      return null;
  }
}

/**
 * @param {PiRecord} request
 * @param {DialogQuestion} dialog
 * @param {Record<string, string> | null} answers
 * @returns {PiRecord} the fields of the extension_ui_response
 */
export function dialogResponse(request, dialog, answers) {
  const [answer] = answers === null ? [] : Object.values(answers);
  if (answer === undefined) {
    return { cancelled: true };
  }
  // A select or a confirm takes back one of the options it offered, never a text of the page
  if (dialog.options.length > 0 && !dialog.options.includes(answer)) {
    return { cancelled: true };
  }
  return request.method === 'confirm' ? { confirmed: answer === ANSWER_YES } : { value: answer };
}
