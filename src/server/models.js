import { EFFORT_LEVELS, MAX_MODELS, MODEL_TEXT_MAX_CHARS } from './constants.js';
import { cleanText } from './text.js';

/** @typedef {import('../protocol.js').ModelOption} ModelOption */
/** @typedef {import('../protocol.js').ContextUsage} ContextUsage */
/** @typedef {import('@anthropic-ai/claude-agent-sdk').ModelInfo} ModelInfo */

/**
 * A value that cleaning would change is left out: it goes back to Claude Code as is.
 * @param {ModelInfo[]} infos
 * @returns {ModelOption[]}
 */
export function toModelOptions(infos) {
  /** @type {Map<string, ModelOption>} */
  const options = new Map();
  for (const info of infos) {
    const { value } = info;
    if (
      typeof value !== 'string' ||
      value === '' ||
      cleanText(value, MODEL_TEXT_MAX_CHARS) !== value
    ) {
      continue;
    }
    if (options.has(value)) {
      continue;
    }
    const resolved = cleanText(info.resolvedModel, MODEL_TEXT_MAX_CHARS);
    options.set(value, {
      value,
      resolved: resolved === '' ? null : resolved,
      name: cleanText(info.displayName, MODEL_TEXT_MAX_CHARS) || value,
      description: cleanText(info.description, MODEL_TEXT_MAX_CHARS),
      efforts: EFFORT_LEVELS.filter((level) => info.supportedEffortLevels?.includes(level)),
    });
    if (options.size === MAX_MODELS) {
      break;
    }
  }
  return [...options.values()];
}

/**
 * @param {unknown} value
 * @returns {value is number}
 */
const isCount = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0;

/**
 * A Claude Code that does not say whether it compacts on its own counts as one that does, so
 * nothing offers a compaction it would make anyway.
 * @param {{percentage?: unknown, totalTokens?: unknown, maxTokens?: unknown, isAutoCompactEnabled?: unknown}} usage
 * @returns {ContextUsage | null}
 */
export function toContextUsage({ percentage, totalTokens, maxTokens, isAutoCompactEnabled }) {
  if (!isCount(percentage) || !isCount(totalTokens) || !isCount(maxTokens)) {
    return null;
  }
  return {
    percentage: Math.round(percentage),
    totalTokens,
    maxTokens,
    autoCompact: isAutoCompactEnabled !== false,
  };
}
