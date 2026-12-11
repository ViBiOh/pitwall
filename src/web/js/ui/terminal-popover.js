import { highlighted } from './code.js';
import { copyButton } from './copy-button.js';
import { make } from './dom.js';

export function createTerminalPopover() {
  let command = '';
  /** @type {boolean|null} */
  let shownLive = null;
  const code = make('code');
  const note = make('p', { class: 'popover-note muted' });
  const root = make(
    'div',
    {
      class: 'popover terminal-popover',
      role: 'dialog',
      'aria-label': 'Open in Claude Code',
      tabindex: -1,
      hidden: true,
    },
    make('h2', { class: 'popover-title' }, 'Open in Claude Code'),
    make(
      'div',
      { class: 'terminal-command' },
      make('pre', null, code),
      copyButton(() => command, 'Copy the command'),
    ),
    note,
  );

  return {
    el: root,
    /**
     * @param {string} nextCommand
     * @param {boolean} live
     * @param {boolean} open
     */
    update(nextCommand, live, open) {
      const wasHidden = root.hidden;
      root.hidden = !open;
      if (!open) {
        return;
      }
      if (!wasHidden && nextCommand === command && live === shownLive) {
        return;
      }
      shownLive = live;
      command = nextCommand;
      code.replaceChildren(...highlighted(nextCommand, 'bash'));
      note.textContent = live
        ? 'Run it in a terminal on the host. Close the session here first, or both will write to the same transcript.'
        : 'Run it in a terminal on the host, where the transcript of the session is kept.';
      if (wasHidden) {
        root.focus();
      }
    },
  };
}
