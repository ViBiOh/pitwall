import { nameHue } from '../lib/host.js';
import { make, setChildren, setCss } from './dom.js';

/**
 * @param {{onSubmit: (value: string) => void}} deps an empty value tries the token this browser already holds
 */
export function createLogin({ onSubmit }) {
  const input = /** @type {HTMLInputElement} */ (
    make('input', {
      type: 'text',
      name: 'login',
      class: 'login-input',
      placeholder: 'Login link',
      'aria-label': 'Login link',
      autocomplete: 'off',
      spellcheck: false,
    })
  );
  const error = make('p', { class: 'login-error', role: 'alert', hidden: true });
  const hostLabel = make('p', { class: 'login-host', hidden: true });
  const form = make(
    'form',
    { class: 'login-card' },
    make('img', { class: 'login-mark', src: '/icon.svg', alt: '' }),
    make('h1', { class: 'wordmark' }, 'pitwall'),
    hostLabel,
    make('p', { class: 'muted' }, 'Paste the one time login link.'),
    input,
    error,
    make('button', { type: 'submit', class: 'primary' }, 'Sign in'),
    make(
      'p',
      { class: 'muted login-hint' },
      'Run ',
      make('code', null, 'make url'),
      ' on the server for a link. It works once and expires after a few minutes.',
    ),
  );
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const value = input.value.trim();
    input.value = '';
    onSubmit(value);
  });
  return {
    el: make('div', { class: 'login' }, form),
    /**
     * @param {string|null} message
     * @param {string|null} name server of an earlier visit
     */
    update(message, name) {
      error.hidden = message === null;
      setChildren(error, message ?? '');
      hostLabel.hidden = name === null;
      setCss(hostLabel, '--host-hue', String(nameHue(name ?? '')));
      setChildren(hostLabel, make('span', { class: 'host-dot' }), name ?? '');
    },
    focus: () => input.focus(),
  };
}
