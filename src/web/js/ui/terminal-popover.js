import { highlighted } from './code.js';
import { copyButton } from './copy-button.js';
import { make } from './dom.js';
import { createPopover } from './popover.js';

export function createTerminalPopover() {
  let command = '';
  /** @type {boolean|null} */
  let shownLive = null;
  const code = make('code');
  const note = make('p', { class: 'popover-note muted' });
  const popover = createPopover({
    title: 'Open in a terminal',
    className: 'terminal-popover',
    children: [
      make(
        'div',
        { class: 'terminal-command' },
        make('pre', null, code),
        copyButton(() => command, 'Copy the command'),
      ),
      note,
    ],
  });

  return {
    el: popover.el,
    /**
     * @param {object} view
     * @param {boolean} view.open
     * @param {string} view.command
     * @param {boolean} view.live
     * @param {string} view.title names the agent the command opens
     */
    update({ open, command: nextCommand, live, title }) {
      popover.retitle(title);
      popover.toggle(open, (opened) => {
        if (!opened && nextCommand === command && live === shownLive) {
          return;
        }
        shownLive = live;
        command = nextCommand;
        code.replaceChildren(...highlighted(nextCommand, 'bash'));
        note.textContent = live
          ? 'Run it in a terminal on the host. Close the session here first, or both will write to the same transcript.'
          : 'Run it in a terminal on the host, where the transcript of the session is kept.';
      });
    },
  };
}
