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
    popover.update({ open: true, command: 'claude --resume abc', live: true });
    const first = one(popover.el, 'code').childNodes[0];
    popover.update({ open: true, command: 'claude --resume abc', live: true });
    assert.equal(one(popover.el, 'code').childNodes[0], first);
  });

  it('rewrites the command when it changes and when the popover opens again', () => {
    const popover = createTerminalPopover();
    popover.update({ open: true, command: 'claude --resume abc', live: true });
    const first = one(popover.el, 'code').childNodes[0];
    popover.update({ open: true, command: 'claude --resume def', live: true });
    assert.equal(one(popover.el, 'code').textContent, 'claude --resume def');
    popover.update({ open: false, command: 'claude --resume def', live: true });
    const second = one(popover.el, 'code').childNodes[0];
    popover.update({ open: true, command: 'claude --resume def', live: true });
    assert.notEqual(one(popover.el, 'code').childNodes[0], second);
    assert.notEqual(second, first);
  });

  it('rewrites the note when the session stops being live', () => {
    const popover = createTerminalPopover();
    popover.update({ open: true, command: 'claude --resume abc', live: true });
    const live = one(popover.el, '.popover-note').textContent;
    popover.update({ open: true, command: 'claude --resume abc', live: false });
    assert.notEqual(one(popover.el, '.popover-note').textContent, live);
  });
});

describe('compact popover', () => {
  it('leaves the text node alone while the label is unchanged', () => {
    const popover = createCompactPopover({ onConfirm: () => {} });
    popover.update({ open: true, label: '72% of the context' });
    const first = one(popover.el, '.compact-usage').childNodes[0];
    popover.update({ open: true, label: '72% of the context' });
    assert.equal(one(popover.el, '.compact-usage').childNodes[0], first);
    popover.update({ open: true, label: '80% of the context' });
    assert.equal(one(popover.el, '.compact-usage').textContent, '80% of the context');
  });
});
