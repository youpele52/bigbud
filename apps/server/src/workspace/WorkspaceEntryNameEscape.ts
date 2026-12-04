/**
 * E4d: a non-UTF-8 entry is listed by a lossless escape of its name (`\xHH` per byte that
 * isn't UTF-8, `\\` for a backslash; E4a). Opening it read only reverses the escape to the raw
 * path bytes, which the transports take as a separate bytes operand (the owner's
 * `relative_path_bytes`, the agent's `path_bytes`), never as text.
 *
 * @module WorkspaceEntryNameEscape
 */
const utf8 = new TextEncoder();

/** The raw bytes an escaped relative path names, or null when it isn't a valid escape. */
export function unescapeEntryPath(escaped: string): Uint8Array | null {
  const out: number[] = [];
  for (let index = 0; index < escaped.length; ) {
    const char = escaped[index]!;
    if (char !== "\\") {
      const code = escaped.codePointAt(index)!;
      const text = String.fromCodePoint(code);
      out.push(...utf8.encode(text));
      index += text.length;
      continue;
    }
    if (escaped[index + 1] === "\\") {
      out.push(0x5c);
      index += 2;
      continue;
    }
    const hex = escaped.slice(index + 2, index + 4);
    if (escaped[index + 1] !== "x" || !/^[0-9a-fA-F]{2}$/.test(hex)) return null;
    out.push(Number.parseInt(hex, 16));
    index += 4;
  }
  return Uint8Array.from(out);
}

/**
 * A raw relative path both transports accept: no NUL and no backslash (backslash names stay
 * unreachable, E4a), no empty, `.` or `..` component, at most 4096 bytes.
 */
export function isReadableBytePath(bytes: Uint8Array): boolean {
  if (bytes.byteLength === 0 || bytes.byteLength > 4096) return false;
  if (bytes.includes(0) || bytes.includes(0x5c)) return false;
  let start = 0;
  for (let index = 0; index <= bytes.byteLength; index += 1) {
    if (index < bytes.byteLength && bytes[index] !== 0x2f) continue;
    const part = bytes.subarray(start, index);
    if (part.byteLength === 0) return false;
    if (part.byteLength <= 2 && part.every((byte) => byte === 0x2e)) return false;
    start = index + 1;
  }
  return true;
}

/** `unescapeEntryPath` checked by `isReadableBytePath`; null when it can't be opened. */
export function entryPathBytes(escaped: string): Uint8Array | null {
  const bytes = unescapeEntryPath(escaped);
  return bytes && isReadableBytePath(bytes) ? bytes : null;
}

export const ESCAPED_NAME_REFUSED =
  "This file's name can't be opened here (it holds a backslash or isn't a valid path).";
