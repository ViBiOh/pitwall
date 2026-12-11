import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { installDom, one } from './dom.js';

installDom();
const { createTerminalPopover } = await import('../../../src/web/js/ui/terminal-popover.js');
const { createCompactPopover } = await import('../../../src/web/js/ui/compact-popover.js');

beforeEach(() => {
  installDom();
});

describe('terminal popover', () => {
  it('keeps its content, and so a selection in it, while the command is unchanged', () => {
    const popover = createTerminalPopover();
    popover.update('claude --resume abc', true, true);
    const first = one(popover.el, 'code').childNodes[0];
    popover.update('claude --resume abc', true, true);
    assert.equal(one(popover.el, 'code').childNodes[0], first);
  });

  it('rewrites the command when it changes and when the popover opens again', () => {
    const popover = createTerminalPopover();
    popover.update('claude --resume abc', true, true);
    const first = one(popover.el, 'code').childNodes[0];
    popover.update('claude --resume def', true, true);
    assert.equal(one(popover.el, 'code').textContent, 'claude --resume def');
    popover.update('claude --resume def', true, false);
    const second = one(popover.el, 'code').childNodes[0];
    popover.update('claude --resume def', true, true);
    assert.notEqual(one(popover.el, 'code').childNodes[0], second);
    assert.notEqual(second, first);
  });

  it('rewrites the note when the session stops being live', () => {
    const popover = createTerminalPopover();
    popover.update('claude --resume abc', true, true);
    const live = one(popover.el, '.popover-note').textContent;
    popover.update('claude --resume abc', false, true);
    assert.notEqual(one(popover.el, '.popover-note').textContent, live);
  });
});

describe('compact popover', () => {
  it('leaves the text node alone while the label is unchanged', () => {
    const popover = createCompactPopover({ onConfirm: () => {} });
    popover.update('72% of the context', true);
    const first = one(popover.el, '.compact-usage').childNodes[0];
    popover.update('72% of the context', true);
    assert.equal(one(popover.el, '.compact-usage').childNodes[0], first);
    popover.update('80% of the context', true);
    assert.equal(one(popover.el, '.compact-usage').textContent, '80% of the context');
  });
});
