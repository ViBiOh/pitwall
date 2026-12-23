/**
 * The busy state of a form while its request is in flight: a flag against a second submit, the
 * `aria-busy` of the form and the disabled submit button.
 * @param {object} deps
 * @param {HTMLElement} deps.form
 * @param {HTMLButtonElement} deps.submit
 */
export function createBusy({ form, submit }) {
  let busy = false;
  return {
    get active() {
      return busy;
    },
    begin() {
      busy = true;
      submit.disabled = true;
      form.setAttribute('aria-busy', 'true');
    },
    end() {
      busy = false;
      submit.disabled = false;
      form.removeAttribute('aria-busy');
    },
  };
}
