import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {} from '../helpers/wire-events.js';
import { fakeEvent, one } from './dom.js';
import {} from './state.js';
import { PAST, calls, setupSidebar, show, sidebar } from './sidebar-harness.js';

/** @typedef {import('../../../src/protocol.js').PastSession} PastSession */
/** @typedef {import('../../../src/web/js/lib/state.js').Action} Action */

setupSidebar();

describe('resize handle', () => {
  const handle = () => one(sidebar.el, '.sidebar-resizer');
  /**
   * @param {string} type
   * @param {Record<string, unknown>} props
   */
  const point = (type, props) =>
    handle().dispatchEvent(fakeEvent(type, { pointerId: 1, button: 0, clientX: 0, ...props }));
  const widen = (/** @type {number} */ width) =>
    show([PAST], [{ type: 'sidebarWidth/changed', value: width }]);

  it('is a separator a keyboard can reach, which tells the current width and its limits', () => {
    assert.deepEqual(
      [
        'role',
        'tabindex',
        'aria-orientation',
        'aria-valuenow',
        'aria-valuemin',
        'aria-valuemax',
      ].map((name) => handle().getAttribute(name)),
      ['separator', '0', 'vertical', '272', '200', '480'],
    );
    widen(320);
    assert.equal(handle().getAttribute('aria-valuenow'), '320');
  });

  it('drags from the width it started at, holding the pointer until it lets go', () => {
    widen(320);
    point('pointerdown', { clientX: 330 });
    assert.equal(handle().capturedPointer, 1);
    assert.equal(handle().classList.contains('is-dragging'), true);
    point('pointermove', { clientX: 360 });
    widen(350);
    point('pointermove', { clientX: 300 });
    point('lostpointercapture', {});
    point('pointermove', { clientX: 400 });
    point('lostpointercapture', {});
    assert.deepEqual(calls, ['resize 350', 'resize 290', 'resize end']);
    assert.equal(handle().classList.contains('is-dragging'), false);
  });

  it('ignores other mouse buttons and other pointers', () => {
    point('pointerdown', { button: 2 });
    point('pointermove', { clientX: 50 });
    assert.equal(handle().capturedPointer, null);
    point('pointerdown', {});
    point('pointermove', { pointerId: 2, clientX: 50 });
    assert.deepEqual(calls, []);
  });

  it('steps with the left and right arrows and leaves the other keys alone', () => {
    /** @type {Record<string, [Record<string, unknown>, string[]]>} */
    const cases = {
      'narrower on the left arrow': [{ key: 'ArrowLeft' }, ['resize 256', 'resize end']],
      'wider on the right arrow': [{ key: 'ArrowRight' }, ['resize 288', 'resize end']],
      'nothing on another key': [{ key: 'ArrowUp' }, []],
      'nothing on the browser Back': [{ key: 'ArrowLeft', altKey: true }, []],
      'nothing with Control': [{ key: 'ArrowRight', ctrlKey: true }, []],
      'nothing with Command': [{ key: 'ArrowLeft', metaKey: true }, []],
    };
    for (const [name, [keys, expected]] of Object.entries(cases)) {
      calls.length = 0;
      const event = fakeEvent('keydown', keys);
      handle().dispatchEvent(event);
      assert.deepEqual(calls, expected, name);
      assert.equal(event.defaultPrevented, expected.length > 0, name);
    }
  });

  it('goes back to the default width on a double click', () => {
    widen(400);
    handle().dispatchEvent(fakeEvent('dblclick'));
    assert.deepEqual(calls, ['resize 272', 'resize end']);
  });
});
