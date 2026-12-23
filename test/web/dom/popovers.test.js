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
    popover.update({
      open: true,
      command: 'claude --resume abc',
      live: true,
      title: 'Open in Claude Code',
    });
    const first = one(popover.el, 'code').childNodes[0];
    popover.update({
      open: true,
      command: 'claude --resume abc',
      live: true,
      title: 'Open in Claude Code',
    });
    assert.equal(one(popover.el, 'code').childNodes[0], first);
  });

  it('rewrites the command when it changes and when the popover opens again', () => {
    const popover = createTerminalPopover();
    popover.update({
      open: true,
      command: 'claude --resume abc',
      live: true,
      title: 'Open in Claude Code',
    });
    const first = one(popover.el, 'code').childNodes[0];
    popover.update({
      open: true,
      command: 'claude --resume def',
      live: true,
      title: 'Open in Claude Code',
    });
    assert.equal(one(popover.el, 'code').textContent, 'claude --resume def');
    popover.update({
      open: false,
      command: 'claude --resume def',
      live: true,
      title: 'Open in Claude Code',
    });
    const second = one(popover.el, 'code').childNodes[0];
    popover.update({
      open: true,
      command: 'claude --resume def',
      live: true,
      title: 'Open in Claude Code',
    });
    assert.notEqual(one(popover.el, 'code').childNodes[0], second);
    assert.notEqual(second, first);
  });

  it('takes its title and accessible name from the agent of the session', () => {
    const popover = createTerminalPopover();
    popover.update({ open: true, command: 'pi --session abc', live: true, title: 'Open in pi' });
    assert.equal(one(popover.el, '.popover-title').textContent, 'Open in pi');
    assert.equal(popover.el.getAttribute('aria-label'), 'Open in pi');
  });

  it('rewrites the note when the session stops being live', () => {
    const popover = createTerminalPopover();
    popover.update({
      open: true,
      command: 'claude --resume abc',
      live: true,
      title: 'Open in Claude Code',
    });
    const live = one(popover.el, '.popover-note').textContent;
    popover.update({
      open: true,
      command: 'claude --resume abc',
      live: false,
      title: 'Open in Claude Code',
    });
    assert.notEqual(one(popover.el, '.popover-note').textContent, live);
  });
});

describe('compact popover', () => {
  it('leaves the text node alone while the label is unchanged', () => {
    const popover = createCompactPopover({ onConfirm: () => {} });
    popover.update({ open: true, label: '72% of the context', agent: 'pi' });
    const first = one(popover.el, '.compact-usage').childNodes[0];
    popover.update({ open: true, label: '72% of the context', agent: 'pi' });
    assert.equal(one(popover.el, '.compact-usage').childNodes[0], first);
    popover.update({ open: true, label: '80% of the context', agent: 'pi' });
    assert.equal(one(popover.el, '.compact-usage').textContent, '80% of the context');
  });

  it('names the agent of the session in its note', () => {
    const popover = createCompactPopover({ onConfirm: () => {} });
    popover.update({ open: true, label: '72% of the context', agent: 'pi' });
    assert.ok(one(popover.el, '.popover-note').textContent.startsWith('pi replaces the history'));
    popover.update({ open: true, label: '72% of the context', agent: 'Claude Code' });
    assert.ok(
      one(popover.el, '.popover-note').textContent.startsWith('Claude Code replaces the history'),
    );
  });
});
