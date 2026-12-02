import { DIFF_CONTEXT_LINES, DIFF_MAX_EDIT_DISTANCE, DIFF_MAX_LINES } from '../constants.js';

/** @typedef {{op: 'eq'|'add'|'del', text: string, oldNo: number|null, newNo: number|null}} DiffRow */
/** @typedef {{rows: DiffRow[], skippedBefore: number}} Hunk */
/** @typedef {{hunks: Hunk[], skippedAfter: number}} HunkSet */
/** @typedef {import('../../../protocol.js').PatchHunk} PatchHunk */

/** @typedef {{op: 'eq'|'add'|'del', text: string}} RawRow */

/**
 * @param {string} text
 * @returns {string[]}
 */
function splitLines(text) {
  return text === '' ? [] : text.split('\n');
}

/**
 * @param {string[]} left
 * @param {string[]} right
 * @param {number} maxD
 * @returns {RawRow[]|null} null when the edit distance exceeds maxD
 */
function myers(left, right, maxD) {
  const leftLength = left.length;
  const rightLength = right.length;
  const limit = Math.min(leftLength + rightLength, maxD);
  const offset = limit + 1;
  const furthest = new Int32Array(2 * offset + 1);
  /** @type {Int32Array[]} */
  const trace = [];
  let found = -1;

  for (let depth = 0; depth <= limit && found === -1; depth++) {
    trace.push(furthest.slice(offset - depth, offset + depth + 1));
    for (let k = -depth; k <= depth; k += 2) {
      let oldIndex =
        k === -depth || (k !== depth && furthest[offset + k - 1] < furthest[offset + k + 1])
          ? furthest[offset + k + 1]
          : furthest[offset + k - 1] + 1;
      let newIndex = oldIndex - k;
      while (
        oldIndex < leftLength &&
        newIndex < rightLength &&
        left[oldIndex] === right[newIndex]
      ) {
        oldIndex++;
        newIndex++;
      }
      furthest[offset + k] = oldIndex;
      if (oldIndex >= leftLength && newIndex >= rightLength) {
        found = depth;
        break;
      }
    }
  }
  if (found === -1) {
    return null;
  }

  /** @type {RawRow[]} */
  const reversed = [];
  let oldIndex = leftLength;
  let newIndex = rightLength;
  for (let depth = found; depth > 0; depth--) {
    const prev = trace[depth];
    const k = oldIndex - newIndex;
    const prevK =
      k === -depth || (k !== depth && prev[k - 1 + depth] < prev[k + 1 + depth]) ? k + 1 : k - 1;
    const prevX = prev[prevK + depth];
    const prevY = prevX - prevK;
    while (oldIndex > prevX && newIndex > prevY) {
      oldIndex--;
      newIndex--;
      reversed.push({ op: 'eq', text: left[oldIndex] });
    }
    if (oldIndex === prevX) {
      reversed.push({ op: 'add', text: right[prevY] });
    } else {
      reversed.push({ op: 'del', text: left[prevX] });
    }
    oldIndex = prevX;
    newIndex = prevY;
  }
  while (oldIndex > 0 && newIndex > 0) {
    oldIndex--;
    newIndex--;
    reversed.push({ op: 'eq', text: left[oldIndex] });
  }
  return reversed.reverse();
}

/**
 * @param {string} before
 * @param {string} after
 * @param {{maxD?: number, maxLines?: number}} [limits]
 * @returns {{rows: DiffRow[], approximate: boolean}}
 */
export function diffLines(
  before,
  after,
  { maxD = DIFF_MAX_EDIT_DISTANCE, maxLines = DIFF_MAX_LINES } = {},
) {
  const left = splitLines(before);
  const right = splitLines(after);
  let prefix = 0;
  while (prefix < left.length && prefix < right.length && left[prefix] === right[prefix]) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < left.length - prefix &&
    suffix < right.length - prefix &&
    left[left.length - 1 - suffix] === right[right.length - 1 - suffix]
  ) {
    suffix++;
  }
  const midLeft = left.slice(prefix, left.length - suffix);
  const midRight = right.slice(prefix, right.length - suffix);

  let approximate = false;
  let middle = midLeft.length + midRight.length > maxLines ? null : myers(midLeft, midRight, maxD);
  if (middle === null) {
    approximate = true;
    middle = [
      ...midLeft.map((text) => /** @type {const} */ ({ op: 'del', text })),
      ...midRight.map((text) => /** @type {const} */ ({ op: 'add', text })),
    ];
  }

  /** @type {RawRow[]} */
  const raw = [
    ...left.slice(0, prefix).map((text) => /** @type {const} */ ({ op: 'eq', text })),
    ...middle,
    ...left.slice(left.length - suffix).map((text) => /** @type {const} */ ({ op: 'eq', text })),
  ];

  let oldNo = 0;
  let newNo = 0;
  const rows = raw.map(({ op: operation, text }) => {
    if (operation !== 'add') {
      oldNo++;
    }
    if (operation !== 'del') {
      newNo++;
    }
    return {
      op: operation,
      text,
      oldNo: operation === 'add' ? null : oldNo,
      newNo: operation === 'del' ? null : newNo,
    };
  });
  return { rows, approximate };
}

/**
 * @param {DiffRow[]} rows
 * @param {number} [context]
 * @returns {HunkSet}
 */
export function toHunks(rows, context = DIFF_CONTEXT_LINES) {
  const changed = [];
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].op !== 'eq') {
      changed.push(i);
    }
  }
  if (changed.length === 0) {
    return { hunks: [], skippedAfter: rows.length };
  }

  /** @type {Hunk[]} */
  const hunks = [];
  let previousEnd = -1;
  let groupStart = 0;
  for (let position = 0; position < changed.length; position++) {
    const isLast = position === changed.length - 1;
    if (!isLast && changed[position + 1] - changed[position] - 1 <= 2 * context) {
      continue;
    }
    const start = Math.max(0, changed[groupStart] - context);
    const end = Math.min(rows.length - 1, changed[position] + context);
    const slice = rows.slice(start, end + 1);
    hunks.push({ rows: slice, skippedBefore: start - previousEnd - 1 });
    previousEnd = end;
    groupStart = position + 1;
  }
  return { hunks, skippedAfter: rows.length - 1 - previousEnd };
}

/**
 * @param {PatchHunk[]} patch
 * @returns {HunkSet}
 */
export function fromStructuredPatch(patch) {
  let previousOldEnd = 0;
  const hunks = patch.map((hunk) => {
    let oldNo = hunk.oldStart;
    let newNo = hunk.newStart;
    /** @type {DiffRow[]} */
    const rows = [];
    for (const line of hunk.lines) {
      const mark = line[0];
      const text = line.slice(1);
      if (mark === ' ') {
        rows.push({ op: 'eq', text, oldNo: oldNo++, newNo: newNo++ });
      } else if (mark === '-') {
        rows.push({ op: 'del', text, oldNo: oldNo++, newNo: null });
      } else if (mark === '+') {
        rows.push({ op: 'add', text, oldNo: null, newNo: newNo++ });
      }
    }
    const skippedBefore = Math.max(0, hunk.oldStart - previousOldEnd - 1);
    previousOldEnd = hunk.oldStart + hunk.oldLines - 1;
    return {
      header: `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`,
      rows,
      skippedBefore,
    };
  });
  return { hunks, skippedAfter: 0 };
}

/**
 * @param {DiffRow[]} rows
 * @returns {{added: number, removed: number}}
 */
export function diffStats(rows) {
  let added = 0;
  let removed = 0;
  for (const row of rows) {
    if (row.op === 'add') {
      added++;
    } else if (row.op === 'del') {
      removed++;
    }
  }
  return { added, removed };
}
