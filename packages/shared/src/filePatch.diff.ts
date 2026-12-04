/**
 * E4c review finding 1: a patch with one edit per changed region rather than one span from the
 * first change to the last, so editing the first and last lines of a large file sends two short
 * edits instead of almost the whole file.
 *
 * Cost is bounded: the common prefix and suffix are trimmed first, then the lines between are
 * aligned on lines that occur exactly once on each side (patience diff: hashing and a longest
 * increasing subsequence, O(n log n)), and each gap between aligned runs becomes one edit,
 * trimmed to the bytes that differ. A middle with more than `DIFF_MAX_LINES` lines on either
 * side, or with no unique lines, stays one edit. Edits closer than `DIFF_MERGE_GAP_BYTES` are
 * merged, and so are the closest ones when there would be more than `maxEdits`.
 *
 * @module filePatch.diff
 */
import { diffBytes, type FilePatch } from "./filePatch.ts";

export const DIFF_MAX_EDITS = 1024;
/** Beyond this many lines in the changed middle the patch stays a single edit. */
export const DIFF_MAX_LINES = 2_000_000;
/** Each edit costs a host range and wire bytes: nearer edits travel as one. */
export const DIFF_MERGE_GAP_BYTES = 64;

/** [baseStart, baseEnd, resultStart, resultEnd) in absolute byte offsets. */
type Hunk = [number, number, number, number];

function lineStarts(bytes: Uint8Array, from: number, to: number): Uint32Array | undefined {
  let count = 1;
  for (let index = from; index < to; index += 1) if (bytes[index] === 0x0a) count += 1;
  if (count > DIFF_MAX_LINES) return undefined;
  const starts = new Uint32Array(count + 1);
  let line = 1;
  starts[0] = from;
  for (let index = from; index < to; index += 1)
    if (bytes[index] === 0x0a && index + 1 < to) starts[line++] = index + 1;
  starts[line] = to;
  return starts.subarray(0, line + 1);
}

function hashLine(bytes: Uint8Array, start: number, end: number): number {
  let hash = 0x811c9dc5;
  for (let index = start; index < end; index += 1)
    hash = Math.imul(hash ^ bytes[index]!, 0x01000193);
  return (hash ^ (end - start)) >>> 0;
}

function sameRange(a: Uint8Array, aStart: number, aEnd: number, b: Uint8Array, bStart: number) {
  for (let index = 0; index < aEnd - aStart; index += 1)
    if (a[aStart + index] !== b[bStart + index]) return false;
  return true;
}

/** Index of each line whose hash occurs once (-1 when repeated). */
function uniqueLines(bytes: Uint8Array, starts: Uint32Array): Map<number, number> {
  const seen = new Map<number, number>();
  for (let line = 0; line + 1 < starts.length; line += 1) {
    const hash = hashLine(bytes, starts[line]!, starts[line + 1]!);
    seen.set(hash, seen.has(hash) ? -1 : line);
  }
  return seen;
}

/** Aligned line pairs (base, result), increasing on both sides. */
function anchors(
  base: Uint8Array,
  baseStarts: Uint32Array,
  result: Uint8Array,
  resultStarts: Uint32Array,
): Array<[number, number]> {
  const baseUnique = uniqueLines(base, baseStarts);
  const resultUnique = uniqueLines(result, resultStarts);
  const pairs: Array<[number, number]> = [];
  for (const [hash, resultLine] of resultUnique) {
    const baseLine = baseUnique.get(hash);
    if (resultLine < 0 || baseLine === undefined || baseLine < 0) continue;
    const [bs, be, rs, re] = [
      baseStarts[baseLine]!,
      baseStarts[baseLine + 1]!,
      resultStarts[resultLine]!,
      resultStarts[resultLine + 1]!,
    ];
    if (be - bs === re - rs && sameRange(base, bs, be, result, rs))
      pairs.push([baseLine, resultLine]);
  }
  pairs.sort((a, b) => a[1] - b[1]);
  // Longest increasing subsequence on the base line (patience sorting).
  const tails: number[] = [];
  const previous = new Int32Array(pairs.length).fill(-1);
  for (let index = 0; index < pairs.length; index += 1) {
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (pairs[tails[middle]!]![0] < pairs[index]![0]) low = middle + 1;
      else high = middle;
    }
    if (low > 0) previous[index] = tails[low - 1]!;
    tails[low] = index;
  }
  const chain: Array<[number, number]> = [];
  for (let index = tails.at(-1) ?? -1; index >= 0; index = previous[index]!)
    chain.push(pairs[index]!);
  return chain.toReversed();
}

/** The byte ranges that differ inside a gap, or none when the gap is equal. */
function trimmed(base: Uint8Array, result: Uint8Array, hunk: Hunk): Hunk | undefined {
  let [bs, be, rs, re] = hunk;
  while (bs < be && rs < re && base[bs] === result[rs]) {
    bs += 1;
    rs += 1;
  }
  while (be > bs && re > rs && base[be - 1] === result[re - 1]) {
    be -= 1;
    re -= 1;
  }
  return bs === be && rs === re ? undefined : [bs, be, rs, re];
}

function hunksBetween(
  base: Uint8Array,
  result: Uint8Array,
  baseStarts: Uint32Array,
  resultStarts: Uint32Array,
): Hunk[] {
  const chain = anchors(base, baseStarts, result, resultStarts);
  const hunks: Hunk[] = [];
  let baseLine = 0;
  let resultLine = 0;
  const lastBase = baseStarts.length - 1;
  const lastResult = resultStarts.length - 1;
  for (const [anchorBase, anchorResult] of [...chain, [lastBase, lastResult] as const]) {
    if (anchorBase < baseLine || anchorResult < resultLine) continue;
    const hunk = trimmed(base, result, [
      baseStarts[baseLine]!,
      baseStarts[anchorBase]!,
      resultStarts[resultLine]!,
      resultStarts[anchorResult]!,
    ]);
    if (hunk) hunks.push(hunk);
    baseLine = anchorBase + 1;
    resultLine = anchorResult + 1;
  }
  return hunks;
}

/** Merges hunks closer than the gap, then the closest ones until at most `maxEdits` remain. */
function merged(hunks: Hunk[], maxEdits: number): Hunk[] {
  if (hunks.length <= 1) return hunks;
  const gaps = hunks.slice(1).map((hunk, index) => hunk[0] - hunks[index]![1]);
  const join = new Uint8Array(gaps.length);
  gaps.forEach((gap, index) => {
    if (gap < DIFF_MERGE_GAP_BYTES) join[index] = 1;
  });
  let remaining = hunks.length - join.reduce((sum, value) => sum + value, 0);
  if (remaining > maxEdits) {
    const order = gaps.map((_, index) => index).toSorted((a, b) => gaps[a]! - gaps[b]!);
    for (const index of order) {
      if (remaining <= maxEdits) break;
      if (join[index]) continue;
      join[index] = 1;
      remaining -= 1;
    }
  }
  const out: Hunk[] = [[...hunks[0]!]];
  for (let index = 1; index < hunks.length; index += 1) {
    const last = out.at(-1)!;
    const hunk = hunks[index]!;
    if (join[index - 1]) {
      last[1] = hunk[1];
      last[3] = hunk[3];
    } else out.push([...hunk]);
  }
  return out;
}

/** A patch from `base` to `result` with one edit per changed region (see the module comment). */
export function diffFileBytes(
  base: Uint8Array,
  result: Uint8Array,
  maxEdits = DIFF_MAX_EDITS,
): FilePatch {
  const single = diffBytes(base, result);
  const edit = single.edits[0];
  if (!edit || maxEdits <= 1) return single;
  const middle: Hunk = [
    edit.offset,
    edit.offset + edit.deleteLength,
    edit.offset,
    edit.offset + edit.insertLength,
  ];
  const baseStarts = lineStarts(base, middle[0], middle[1]);
  const resultStarts = baseStarts && lineStarts(result, middle[2], middle[3]);
  if (!baseStarts || !resultStarts || baseStarts.length < 3 || resultStarts.length < 3)
    return single;
  const hunks = merged(hunksBetween(base, result, baseStarts, resultStarts), maxEdits);
  if (hunks.length <= 1) return single;
  const insertedLength = hunks.reduce((sum, hunk) => sum + hunk[3] - hunk[2], 0);
  const inserted = new Uint8Array(insertedLength);
  let written = 0;
  const edits = hunks.map(([bs, be, rs, re]) => {
    inserted.set(result.subarray(rs, re), written);
    written += re - rs;
    return { offset: bs, deleteLength: be - bs, insertLength: re - rs };
  });
  return { baseSize: base.length, resultSize: result.length, edits, inserted };
}
