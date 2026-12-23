import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {} from '../helpers/wire-events.js';
import { all, fakeEvent, focused, one } from './dom.js';
import { INFO, run } from './state.js';
import {
  ARCHIVED,
  OTHER,
  PAST,
  calls,
  items,
  menu,
  openMenu,
  pressInMenu,
  setupSidebar,
  show,
  sidebar,
  stateOf,
  trigger,
  triggers,
} from './sidebar-harness.js';

/** @typedef {import('../../../src/protocol.js').PastSession} PastSession */
/** @typedef {import('../../../src/web/js/lib/state.js').Action} Action */

setupSidebar();

describe('row menu', () => {
  it('gives every row a menu button a keyboard can reach', () => {
    assert.deepEqual(
      triggers().map((button) => button.dataset.session),
      ['s1', 'p1', 'p2', 'p3'],
    );
    for (const button of triggers()) {
      assert.equal(button.tagName, 'BUTTON');
      assert.equal(button.getAttribute('type'), 'button');
      assert.equal(button.hasAttribute('tabindex'), false);
      assert.equal(button.getAttribute('aria-haspopup'), 'menu');
      assert.equal(button.getAttribute('aria-expanded'), 'false');
    }
    assert.equal(trigger('p1').getAttribute('aria-label'), 'Actions for Fix the flaky test');
  });

  it('only offers Rename and Close for a live session, so it cannot be archived or deleted from the list', () => {
    openMenu('s1');
    assert.deepEqual(
      items().map((item) => item.textContent),
      ['Rename', 'Close'],
    );
    items()[0].click();
    assert.deepEqual(calls, ['rename s1']);
    assert.equal(menu().hidden, true);
  });

  it('closes a live session from its menu', () => {
    openMenu('s1');
    items()[1].click();
    assert.deepEqual(calls, ['close s1']);
    assert.equal(menu().hidden, true);
  });

  it('closes the menu of a live session when it leaves the list', () => {
    openMenu('s1');
    sidebar.update(
      run([
        { type: 'info/loaded', info: INFO, preferredMode: null, preferredHarness: null },
        {
          type: 'past/loaded',
          cwd: null,
          archived: false,
          items: [PAST],
          hasMore: false,
          nextOffset: 1,
          append: false,
        },
      ]),
      0,
    );
    assert.equal(menu().hidden, true);
  });

  it('stays closed until asked and does not open the session', () => {
    assert.equal(menu().hidden, true);
    openMenu('p1');
    assert.equal(menu().hidden, false);
    assert.deepEqual(calls, []);
    assert.equal(trigger('p1').getAttribute('aria-expanded'), 'true');
  });

  it('offers Rename, Archive and Delete for a session, with focus on the first', () => {
    openMenu('p1');
    assert.deepEqual(
      items().map((item) => item.textContent),
      ['Rename', 'Archive', 'Delete…'],
    );
    assert.equal(focused(), items()[0]);
    assert.equal(items()[2].className, 'menu-item menu-danger');
    assert.equal(menu().getAttribute('role'), 'menu');
    assert.deepEqual(
      items().map((item) => item.getAttribute('role')),
      ['menuitem', 'menuitem', 'menuitem'],
    );
  });

  it('offers Unarchive for an archived session', () => {
    openMenu('p2');
    assert.deepEqual(
      items().map((item) => item.textContent),
      ['Rename', 'Unarchive', 'Delete…'],
    );
  });

  /** @type {Record<string, [string, number, string]>} */
  const choices = {
    renames: ['p1', 0, 'rename p1'],
    archives: ['p1', 1, 'archive p1'],
    unarchives: ['p2', 1, 'unarchive p2'],
    'asks to delete': ['p1', 2, 'delete p1'],
    'asks to delete an archived session': ['p2', 2, 'delete p2'],
  };
  for (const [name, [sessionId, index, want]] of Object.entries(choices)) {
    it(`${name}, closes the menu and returns focus to its button`, () => {
      openMenu(sessionId);
      items()[index].click();
      assert.deepEqual(calls, [want]);
      assert.equal(menu().hidden, true);
      assert.equal(trigger(sessionId).getAttribute('aria-expanded'), 'false');
      assert.equal(focused(), trigger(sessionId));
    });
  }

  it('closes on Escape without letting the key interrupt the session', () => {
    openMenu('p1');
    pressInMenu('Escape');
    assert.deepEqual(calls, ['stopped']);
    assert.equal(menu().hidden, true);
    assert.equal(focused(), trigger('p1'));
  });

  it('closes on Tab and leaves focus on its button', () => {
    openMenu('p1');
    pressInMenu('Tab');
    assert.equal(menu().hidden, true);
    assert.equal(focused(), trigger('p1'));
  });

  /** @type {Record<string, [number, string, number]>} */
  const moves = {
    'down moves on': [0, 'ArrowDown', 1],
    'down wraps to the first': [2, 'ArrowDown', 0],
    'up wraps to the last': [0, 'ArrowUp', 2],
    'up moves back': [1, 'ArrowUp', 0],
    'Home jumps to the first': [2, 'Home', 0],
    'End jumps to the last': [0, 'End', 2],
  };
  for (const [name, [from, key, target]] of Object.entries(moves)) {
    it(`arrow keys: ${name}`, () => {
      openMenu('p1');
      items()[from].focus();
      const event = pressInMenu(key);
      assert.equal(focused(), items()[target]);
      assert.equal(event.defaultPrevented, true);
    });
  }

  it('closes on the second press of its own button', () => {
    openMenu('p1');
    openMenu('p1');
    assert.equal(menu().hidden, true);
    assert.equal(focused(), trigger('p1'));
  });

  it('moves to another row when that row opens its menu', () => {
    openMenu('p1');
    openMenu('p3');
    assert.equal(trigger('p1').getAttribute('aria-expanded'), 'false');
    assert.equal(trigger('p3').getAttribute('aria-expanded'), 'true');
    items()[2].click();
    assert.deepEqual(calls, ['delete p3']);
  });

  it('closes when the user presses anywhere else, but not inside the menu or on its button', () => {
    openMenu('p1');
    document.dispatchEvent(fakeEvent('pointerdown', { target: items()[0] }));
    document.dispatchEvent(fakeEvent('pointerdown', { target: trigger('p1') }));
    assert.equal(menu().hidden, false);
    document.dispatchEvent(fakeEvent('pointerdown', { target: document.body }));
    assert.equal(menu().hidden, true);
  });

  it('closes when its session leaves the list', () => {
    openMenu('p1');
    show([ARCHIVED, OTHER]);
    assert.equal(menu().hidden, true);
  });

  it('closes when its session changes archived state elsewhere', () => {
    openMenu('p1');
    show([{ ...PAST, archived: true }, ARCHIVED, OTHER]);
    assert.equal(menu().hidden, true);
  });

  it('stays open across an update that leaves its session alone', () => {
    openMenu('p1');
    show([PAST, ARCHIVED, OTHER]);
    assert.equal(menu().hidden, false);
    assert.equal(trigger('p1').getAttribute('aria-expanded'), 'true');
  });
});

describe('archived sessions', () => {
  it('shows the toggle off by default and reports a change', () => {
    const toggle = one(sidebar.el, 'input[name="show-archived"]');
    assert.equal(toggle.checked, false);
    assert.equal(toggle.parentNode.textContent, 'Show archived');
    toggle.checked = true;
    toggle.dispatchEvent(fakeEvent('change'));
    assert.deepEqual(calls, ['archived true']);
  });

  it('reflects the setting in the store', () => {
    show([PAST], [{ type: 'archived/changed', value: true }]);
    assert.equal(one(sidebar.el, 'input[name="show-archived"]').checked, true);
  });

  it('mutes archived rows and marks them', () => {
    const rows = all(sidebar.el, '.session-row').slice(1);
    assert.deepEqual(
      rows.map((row) => row.className),
      ['session-row', 'session-row is-archived', 'session-row'],
    );
    assert.equal(all(rows[1], '.chip')[0].textContent, 'archived');
    assert.equal(all(rows[0], '.chip').length, 0);
  });

  it('updates a row when its archived state changes', () => {
    show([{ ...PAST, archived: true }, ARCHIVED, OTHER]);
    assert.equal(all(sidebar.el, '.session-row')[1].className, 'session-row is-archived');
  });
});

describe('clean up entries', () => {
  it('sits at the top of the sidebar and starts with every project', () => {
    const entry = all(sidebar.el, 'button').find((button) => button.textContent === 'Clean up…');
    assert.ok(entry);
    const buttons = all(sidebar.el, 'button');
    assert.equal(buttons.indexOf(entry) < buttons.indexOf(triggers()[0]), true);
    entry.click();
    assert.deepEqual(calls, ['cleanup null']);
  });

  it('starts with the project the list is filtered to', () => {
    sidebar.update(
      run([{ type: 'filter/changed', value: '/work/other' }], stateOf([PAST, OTHER])),
      0,
    );
    all(sidebar.el, 'button')
      .find((button) => button.textContent === 'Clean up…')
      .click();
    assert.deepEqual(calls, ['cleanup /work/other']);
  });

  it('is also reachable from every project group', () => {
    const buttons = all(sidebar.el, '.group-action');
    assert.deepEqual(
      buttons.map((button) => button.getAttribute('aria-label')),
      ['Clean up app', 'Clean up other'],
    );
    buttons[1].click();
    buttons[0].click();
    assert.deepEqual(calls, ['cleanup /work/other', 'cleanup /work/app']);
  });
});
