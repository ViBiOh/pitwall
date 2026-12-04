import { make, setChildren } from './dom.js';

/** @typedef {import('../../../protocol.js').Skill} Skill */

/**
 * @param {object} deps
 * @param {(sessionId: string) => Promise<Skill[]|string>} deps.onLoad the skills, or why they could not be read
 */
export function createSkillsPopover({ onLoad }) {
  const status = make('p', { class: 'popover-note muted' });
  const list = make('ul', { class: 'skill-list' });
  const root = make(
    'div',
    {
      class: 'popover skills-popover',
      role: 'dialog',
      'aria-label': 'Skills',
      tabindex: -1,
      hidden: true,
    },
    make('h2', { class: 'popover-title' }, 'Skills'),
    status,
    list,
  );

  let ticket = 0;

  /** @param {string} text @param {boolean} [failed] */
  function say(text, failed = false) {
    status.hidden = text === '';
    status.textContent = text;
    status.className = failed ? 'popover-note dialog-error' : 'popover-note muted';
  }

  /** @param {string} sessionId */
  async function load(sessionId) {
    const mine = ++ticket;
    setChildren(list);
    say('Loading…');
    const loaded = await onLoad(sessionId);
    // The popover may have closed or moved to another session while the list was on its way
    if (mine !== ticket) {
      return;
    }
    if (typeof loaded === 'string') {
      say(loaded, true);
      return;
    }
    say(loaded.length === 0 ? 'No skills in this session.' : '');
    setChildren(
      list,
      loaded.map((skill) =>
        make(
          'li',
          { class: 'skill' },
          make(
            'code',
            { class: 'skill-name' },
            `/${skill.name}`,
            skill.argumentHint === ''
              ? null
              : make('span', { class: 'skill-hint' }, ` ${skill.argumentHint}`),
          ),
          skill.description === ''
            ? null
            : make('span', { class: 'skill-description muted' }, skill.description),
        ),
      ),
    );
  }

  return {
    el: root,
    /**
     * @param {string} sessionId
     * @param {boolean} open
     */
    update(sessionId, open) {
      const wasHidden = root.hidden;
      root.hidden = !open;
      if (!open) {
        ticket += 1;
        return;
      }
      if (wasHidden) {
        root.focus();
        void load(sessionId);
      }
    },
  };
}
