import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPermissionApprovals } from '../../src/server/permission-approvals.js';

const TTL = 1000;

function setup() {
  const clock = { time: 5000 };
  const store = createPermissionApprovals({ now: () => clock.time, ttlMs: TTL });
  return { clock, store };
}

test('a granted approval is spent by the first matching call only', () => {
  const { store } = setup();
  store.grant('Bash', { command: 'ls' }, undefined);
  assert.equal(store.consume('Bash', { command: 'ls' }, undefined), true);
  assert.equal(store.consume('Bash', { command: 'ls' }, undefined), false);
});

test('only the exact call matches', () => {
  const cases = {
    'another input': { tool: 'Bash', input: { command: 'rm' }, agent: undefined, match: false },
    'another tool': { tool: 'Read', input: { command: 'ls' }, agent: undefined, match: false },
    'another agent': { tool: 'Bash', input: { command: 'ls' }, agent: 'sub', match: false },
    'the same call': { tool: 'Bash', input: { command: 'ls' }, agent: undefined, match: true },
  };
  for (const [name, { tool, input, agent, match }] of Object.entries(cases)) {
    const { store } = setup();
    store.grant('Bash', { command: 'ls' }, undefined);
    assert.equal(store.consume(tool, input, agent), match, name);
  }
});

test('key order inside objects does not matter, the order of array items does', () => {
  const cases = {
    'reordered keys': {
      granted: { a: 1, b: { c: 2, d: 3 } },
      asked: { b: { d: 3, c: 2 }, a: 1 },
      match: true,
    },
    'reordered items': { granted: { list: [1, 2] }, asked: { list: [2, 1] }, match: false },
    'no input against an empty one': { granted: undefined, asked: {}, match: true },
  };
  for (const [name, { granted, asked, match }] of Object.entries(cases)) {
    const { store } = setup();
    store.grant('Tool', granted, undefined);
    assert.equal(store.consume('Tool', asked, undefined), match, name);
  }
});

test('an approval expires, and a call that does not match spends nothing', () => {
  const { clock, store } = setup();
  store.grant('Bash', { command: 'ls' }, undefined);
  assert.equal(store.consume('Bash', { command: 'other' }, undefined), false);
  clock.time += TTL;
  assert.equal(store.consume('Bash', { command: 'ls' }, undefined), false);
});

test('clear drops every approval', () => {
  const { store } = setup();
  store.grant('Bash', {}, undefined);
  store.grant('Read', {}, 'sub');
  store.clear();
  assert.equal(store.consume('Bash', {}, undefined), false);
  assert.equal(store.consume('Read', {}, 'sub'), false);
});

test('granting drops the approvals that expired', () => {
  const { clock, store } = setup();
  store.grant('Old', {}, undefined);
  clock.time += TTL;
  store.grant('New', {}, undefined);
  assert.equal(store.consume('Old', {}, undefined), false);
  assert.equal(store.consume('New', {}, undefined), true);
});
