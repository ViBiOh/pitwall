import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_MODELS, MODEL_TEXT_MAX_CHARS } from '../../src/server/constants.js';
import { toContextUsage, toModelOptions } from '../../src/server/models.js';

/** @typedef {import('@anthropic-ai/claude-agent-sdk').ModelInfo} ModelInfo */

const SONNET = {
  value: 'sonnet',
  resolvedModel: 'claude-sonnet-5-5',
  displayName: 'Sonnet',
  description: 'Fast',
};

test('model options keep what the select shows, and only values sent back as is', () => {
  /** @type {Record<string, {infos: any[], want: import('../../src/protocol.js').ModelOption[]}>} */
  const cases = {
    'a full row': {
      infos: [SONNET],
      want: [
        {
          value: 'sonnet',
          resolved: 'claude-sonnet-5-5',
          name: 'Sonnet',
          description: 'Fast',
          efforts: [],
        },
      ],
    },
    'no resolved model nor description': {
      infos: [{ value: 'opus', displayName: 'Opus' }],
      want: [{ value: 'opus', resolved: null, name: 'Opus', description: '', efforts: [] }],
    },
    'no display name': {
      infos: [{ value: 'opus', displayName: '  ' }],
      want: [{ value: 'opus', resolved: null, name: 'opus', description: '', efforts: [] }],
    },
    'control characters in the text': {
      infos: [{ value: 'opus', displayName: 'Op\u0000us', description: 'a\nb' }],
      want: [{ value: 'opus', resolved: null, name: 'Op us', description: 'a b', efforts: [] }],
    },
    'effort levels, known ones only, once and in order': {
      infos: [{ ...SONNET, supportedEffortLevels: ['max', 'low', 'turbo', 'low'] }],
      want: [
        {
          value: 'sonnet',
          resolved: 'claude-sonnet-5-5',
          name: 'Sonnet',
          description: 'Fast',
          efforts: ['low', 'max'],
        },
      ],
    },
    'a value cleaning would change': { infos: [{ value: 'op us\n', displayName: 'x' }], want: [] },
    'an empty value': { infos: [{ value: '', displayName: 'x' }], want: [] },
    'a value that is not a string': { infos: [{ value: 3, displayName: 'x' }], want: [] },
    'a repeated value': {
      infos: [SONNET, { ...SONNET, displayName: 'Again' }],
      want: [
        {
          value: 'sonnet',
          resolved: 'claude-sonnet-5-5',
          name: 'Sonnet',
          description: 'Fast',
          efforts: [],
        },
      ],
    },
  };
  for (const [name, { infos, want }] of Object.entries(cases)) {
    assert.deepEqual(toModelOptions(/** @type {ModelInfo[]} */ (infos)), want, name);
  }
});

test('model options are bounded in count and length', () => {
  const many = Array.from({ length: MAX_MODELS + 5 }, (_unused, index) => ({
    value: `model-${index}`,
    displayName: 'x'.repeat(MODEL_TEXT_MAX_CHARS * 2),
    description: '',
  }));
  const options = toModelOptions(/** @type {ModelInfo[]} */ (many));
  assert.equal(options.length, MAX_MODELS);
  assert.equal([...options[0].name].length, MODEL_TEXT_MAX_CHARS);
});

test('context usage keeps the three numbers and whether Claude Code compacts on its own, or nothing when a number is unusable', () => {
  /** @type {Record<string, {usage: Record<string, unknown>, want: unknown}>} */
  const cases = {
    'a usual answer': {
      usage: {
        percentage: 54.6,
        totalTokens: 109_000,
        maxTokens: 200_000,
        categories: [],
        isAutoCompactEnabled: true,
      },
      want: { percentage: 55, totalTokens: 109_000, maxTokens: 200_000, autoCompact: true },
    },
    'over the window': {
      usage: { percentage: 104, totalTokens: 208_000, maxTokens: 200_000 },
      want: { percentage: 104, totalTokens: 208_000, maxTokens: 200_000, autoCompact: true },
    },
    'autocompact off': {
      usage: {
        percentage: 72,
        totalTokens: 144_000,
        maxTokens: 200_000,
        isAutoCompactEnabled: false,
      },
      want: { percentage: 72, totalTokens: 144_000, maxTokens: 200_000, autoCompact: false },
    },
    'autocompact not a boolean': {
      usage: {
        percentage: 72,
        totalTokens: 144_000,
        maxTokens: 200_000,
        isAutoCompactEnabled: 'no',
      },
      want: { percentage: 72, totalTokens: 144_000, maxTokens: 200_000, autoCompact: true },
    },
    'a missing field': { usage: { percentage: 3, totalTokens: 10 }, want: null },
    'a negative count': { usage: { percentage: 3, totalTokens: -1, maxTokens: 10 }, want: null },
    'not a number': { usage: { percentage: '3', totalTokens: 1, maxTokens: 10 }, want: null },
    'not finite': { usage: { percentage: Infinity, totalTokens: 1, maxTokens: 10 }, want: null },
  };
  for (const [name, { usage, want }] of Object.entries(cases)) {
    assert.deepEqual(toContextUsage(usage), want, name);
  }
});
