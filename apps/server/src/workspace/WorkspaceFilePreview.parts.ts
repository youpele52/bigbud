/**
 * E4d: large preview texts delivered to the app in parts (`projects.readFilePreviewPart`)
 * instead of one JSON reply. A decoded text is held as its decode pieces (never joined, so no
 * string-length limit applies here) and served in parts of at most
 * `PROJECT_PREVIEW_PART_MAX_CHARS`, in order. Serving part `n + 1` drops part `n`, so the
 * server's copy shrinks while the app reads; the part just served can be asked again (a
 * retry after a lost reply). A held text belongs to the connection that read it, and is
 * dropped `PREVIEW_PARTS_LINGER_MS` after its last part, on `release`, after
 * `PREVIEW_PARTS_IDLE_MS` without a
 * request, when its connection closes (`releasePreviewPartsForOwner`), when that connection
 * holds more than `PREVIEW_PARTS_MAX_HELD` (its own oldest first), or past
 * `PREVIEW_PARTS_MAX_HELD_TOTAL` across all (unbound, then oldest, first). An unbound text
 * (its reply failed) goes after `PREVIEW_PARTS_UNBOUND_MS`. Dropping
 * gives back the read's memory budget.
 *
 * @module WorkspaceFilePreview.parts
 */
import { randomUUID } from "node:crypto";

import { PROJECT_PREVIEW_PART_MAX_CHARS } from "@bigbud/contracts/workspace/projectReadPreview.ts";

export const PREVIEW_PARTS_IDLE_MS = 60_000;
/** Texts one connection holds; a new one drops that connection's oldest (never another's). */
export const PREVIEW_PARTS_MAX_HELD = 8;
/** Texts held across all connections before the oldest go (memory pressure only). */
export const PREVIEW_PARTS_MAX_HELD_TOTAL = 64;
/** How long a text waits to be bound to the connection its reply went to. */
export const PREVIEW_PARTS_UNBOUND_MS = 10_000;
/** How long the last part stays after it was served (a retry after a lost reply). */
export const PREVIEW_PARTS_LINGER_MS = 5_000;

interface HeldText {
  /** Decode pieces still held; `undefined` once served past. */
  readonly pieces: (string | undefined)[];
  /** Part `n` covers pieces `bounds[n]` up to `bounds[n + 1]` (with sliced pieces split). */
  readonly bounds: readonly number[];
  readonly chars: number;
  owner: string | undefined;
  /** The next part the app may ask for beyond the last one served. */
  next: number;
  timer: ReturnType<typeof setTimeout> | undefined;
  readonly release: () => void;
}

const held = new Map<string, HeldText>();

/** Splits pieces longer than a part at a code point boundary, then groups them into parts. */
function layout(pieces: readonly string[], partChars: number) {
  const split: string[] = [];
  for (const piece of pieces) {
    let start = 0;
    while (piece.length - start > partChars) {
      let end = start + partChars;
      const last = piece.charCodeAt(end - 1);
      if (last >= 0xd800 && last <= 0xdbff) end -= 1;
      split.push(piece.slice(start, end));
      start = end;
    }
    split.push(start === 0 ? piece : piece.slice(start));
  }
  const bounds = [0];
  let size = 0;
  split.forEach((piece, index) => {
    if (size > 0 && size + piece.length > partChars) {
      bounds.push(index);
      size = 0;
    }
    size += piece.length;
  });
  bounds.push(split.length);
  return { pieces: split as (string | undefined)[], bounds };
}

function drop(handle: string): void {
  const entry = held.get(handle);
  if (!entry) return;
  held.delete(handle);
  if (entry.timer) clearTimeout(entry.timer);
  entry.pieces.fill(undefined);
  entry.release();
}

function touch(handle: string, entry: HeldText, ms = PREVIEW_PARTS_IDLE_MS): void {
  if (entry.timer) clearTimeout(entry.timer);
  entry.timer = setTimeout(() => drop(handle), ms);
  entry.timer.unref?.();
}

/**
 * Holds a decoded text for delivery in parts; `release` (the read's memory budget) runs once
 * the text is dropped. Bind it to a connection with `bindPreviewParts` before serving.
 */
export function holdPreviewText(
  pieces: readonly string[],
  release: () => void = () => undefined,
  partChars = PROJECT_PREVIEW_PART_MAX_CHARS,
): { readonly handle: string; readonly count: number; readonly chars: number } {
  while (held.size >= PREVIEW_PARTS_MAX_HELD_TOTAL) {
    const unbound = [...held].find(([, entry]) => entry.owner === undefined)?.[0];
    drop(unbound ?? held.keys().next().value!);
  }
  const handle = `preview-${randomUUID()}`;
  const laid = layout(pieces, partChars);
  const chars = pieces.reduce((total, piece) => total + piece.length, 0);
  const entry: HeldText = { ...laid, chars, owner: undefined, next: 0, timer: undefined, release };
  held.set(handle, entry);
  touch(handle, entry, PREVIEW_PARTS_UNBOUND_MS);
  return { handle, count: laid.bounds.length - 1, chars };
}

/** Gives a held text to the connection the preview reply goes to (once). */
export function bindPreviewParts(handle: string, owner: string): void {
  const entry = held.get(handle);
  if (!entry || entry.owner !== undefined) return;
  const own = [...held].filter(([, other]) => other.owner === owner);
  while (own.length >= PREVIEW_PARTS_MAX_HELD) drop(own.shift()![0]);
  entry.owner = owner;
  touch(handle, entry);
}

/** Drops every text a closed connection still holds. */
export function releasePreviewPartsForOwner(owner: string): void {
  for (const [handle, entry] of [...held]) if (entry.owner === owner) drop(handle);
}

export type PreviewPartAnswer =
  | { readonly kind: "text"; readonly text: string }
  /** Unknown, dropped, another connection's, or a part out of order. */
  | { readonly kind: "gone" };

/** Part `index` of a held text for `owner` (see the module comment for the order rule). */
export function takePreviewPart(handle: string, index: number, owner: string): PreviewPartAnswer {
  const entry = held.get(handle);
  if (!entry || entry.owner !== owner) return { kind: "gone" };
  const count = entry.bounds.length - 1;
  if (!Number.isInteger(index) || index < 0 || index >= count) return { kind: "gone" };
  // The next part, or the last one served again.
  if (index !== entry.next && index !== entry.next - 1) return { kind: "gone" };
  if (index === entry.next && index > 0) {
    for (let piece = entry.bounds[index - 1]!; piece < entry.bounds[index]!; piece += 1)
      entry.pieces[piece] = undefined;
  }
  const slice = entry.pieces.slice(entry.bounds[index], entry.bounds[index + 1]);
  if (slice.some((piece) => piece === undefined)) return { kind: "gone" };
  entry.next = Math.max(entry.next, index + 1);
  const text = slice.join("");
  // The last part stays a moment for a retry, then everything goes.
  touch(handle, entry, index === count - 1 ? PREVIEW_PARTS_LINGER_MS : PREVIEW_PARTS_IDLE_MS);
  return { kind: "text", text };
}

/** Drops a held text early (the app stopped reading); only its owner can. */
export function releasePreviewParts(handle: string, owner: string): void {
  if (held.get(handle)?.owner === owner) drop(handle);
}

/** Held texts and their characters (tests and diagnostics). */
export function previewPartsUsage() {
  return {
    held: held.size,
    chars: [...held.values()].reduce((sum, entry) => sum + entry.chars, 0),
  };
}
