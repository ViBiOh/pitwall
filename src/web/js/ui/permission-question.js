import { revealInvisible } from '../lib/format.js';
import { make } from './dom.js';
import { renderMd } from './md.js';

let questionCounter = 0;

/**
 * The free text field, which a question without options asks for alone.
 * @param {Record<string, unknown>} data
 * @param {string} question
 * @param {boolean} alone
 * @param {number} [maxChars]
 * @returns {HTMLInputElement|HTMLTextAreaElement|null}
 */
function freeTextField(data, question, alone, maxChars) {
  if (data.freeText === false) {
    return null;
  }
  const fallback = alone ? '' : 'Other…';
  const attributes = {
    placeholder: typeof data.placeholder === 'string' ? data.placeholder : fallback,
    'aria-label': alone ? `Answer for ${question}` : `Other answer for ${question}`,
    maxlength: maxChars,
    autocomplete: 'off',
  };
  const field = /** @type {HTMLInputElement|HTMLTextAreaElement} */ (
    data.multiline === true
      ? make('textarea', { ...attributes, rows: 8 })
      : make('input', { ...attributes, type: 'text' })
  );
  if (typeof data.prefill === 'string') {
    field.value = data.prefill;
  }
  return field;
}

/**
 * @param {unknown} raw
 * @param {() => void} onChange
 * @param {number} [maxChars] longest answer the server accepts
 * @returns {{element: HTMLElement, question: string, answer: () => string|null}}
 */
export function buildQuestion(raw, onChange, maxChars) {
  /** @type {Record<string, unknown>} */
  const data = typeof raw === 'object' && raw !== null ? { ...raw } : {};
  const question = String(data.question ?? '');
  const multi = data.multiSelect === true;
  /** @type {{label?: unknown, description?: unknown, preview?: unknown}[]} */
  const options = (Array.isArray(data.options) ? data.options : []).filter(
    (option) => typeof option === 'object' && option !== null,
  );
  const group = `question-${questionCounter++}`;
  const other = freeTextField(data, question, options.length === 0, maxChars);

  /** @type {HTMLInputElement[]} */
  const inputs = [];
  other?.addEventListener('input', () => {
    if (!multi && other.value.trim() !== '') {
      for (const input of inputs) {
        input.checked = false;
      }
    }
    onChange();
  });
  const tiles = options.map((option) => {
    const input = /** @type {HTMLInputElement} */ (
      make('input', {
        type: multi ? 'checkbox' : 'radio',
        name: group,
        value: String(option.label ?? ''),
      })
    );
    input.addEventListener('change', () => {
      if (!multi && input.checked && other) {
        other.value = '';
      }
      onChange();
    });
    inputs.push(input);
    return make(
      'label',
      { class: 'option' },
      input,
      make(
        'span',
        { class: 'option-text' },
        make('span', { class: 'option-label' }, revealInvisible(String(option.label ?? ''))),
        option.description
          ? make('span', { class: 'option-desc' }, revealInvisible(String(option.description)))
          : null,
        typeof option.preview === 'string'
          ? make('span', { class: 'option-preview' }, renderMd(option.preview))
          : null,
      ),
    );
  });

  const element = make(
    'div',
    { class: 'question', role: 'group', 'aria-label': question },
    data.header ? make('span', { class: 'chip' }, revealInvisible(String(data.header))) : null,
    make('p', { class: 'question-text' }, revealInvisible(question)),
    typeof data.detail === 'string'
      ? make('p', { class: 'question-detail' }, revealInvisible(data.detail))
      : null,
    tiles.length > 0 ? make('div', { class: 'options' }, tiles) : null,
    other,
  );

  return {
    element,
    question,
    answer() {
      const labels = inputs.filter((input) => input.checked).map((input) => input.value);
      const free = other?.value.trim() ?? '';
      if (free !== '' && data.multiline === true) {
        return /** @type {HTMLTextAreaElement} */ (other).value;
      }
      if (free !== '') {
        return multi ? [...labels, free].join(', ') : free;
      }
      return labels.length > 0 ? labels.join(', ') : null;
    },
  };
}
