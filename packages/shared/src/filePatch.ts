/**
 * E4c patch saves (remote file editing plan, decision 2): every save is a list of ordered
 * edits against the bytes the editor loaded, plus the bytes the edits insert. The host applies
 * them beside the target and commits only when the result hashes to what was declared and the
 * target still hashes to the base, so a patch never needs the whole file on the wire.
 *
 * @module filePatch
 */

export interface FilePatchEdit {
  /** Where the edit starts in the base. */
  readonly offset: number;
  readonly deleteLength: number;
  readonly insertLength: number;
}

export interface FilePatch {
  readonly baseSize: number;
  readonly resultSize: number;
  readonly edits: ReadonlyArray<FilePatchEdit>;
  /** Every edit's inserted bytes, concatenated in order. */
  readonly inserted: Uint8Array;
}

/**
 * The minimal single-edit patch from the common prefix and suffix of the two byte strings.
 * Equal inputs give no edits.
 */
export function diffBytes(base: Uint8Array, result: Uint8Array): FilePatch {
  const shorter = Math.min(base.length, result.length);
  let prefix = 0;
  while (prefix < shorter && base[prefix] === result[prefix]) prefix += 1;
  let suffix = 0;
  const limit = shorter - prefix;
  while (suffix < limit && base[base.length - 1 - suffix] === result[result.length - 1 - suffix])
    suffix += 1;
  const deleteLength = base.length - prefix - suffix;
  const inserted = result.subarray(prefix, result.length - suffix);
  return {
    baseSize: base.length,
    resultSize: result.length,
    edits:
      deleteLength === 0 && inserted.length === 0
        ? []
        : [{ offset: prefix, deleteLength, insertLength: inserted.length }],
    inserted,
  };
}

/** Applies a patch to its base (the reference the hosts implement). */
export function applyFilePatch(base: Uint8Array, patch: FilePatch): Uint8Array {
  if (base.length !== patch.baseSize) throw new RangeError("patch base size mismatch");
  const out = new Uint8Array(patch.resultSize);
  let read = 0;
  let written = 0;
  let inserted = 0;
  for (const edit of patch.edits) {
    if (edit.offset < read || edit.offset + edit.deleteLength > base.length)
      throw new RangeError("patch edits must be ordered and inside the base");
    out.set(base.subarray(read, edit.offset), written);
    written += edit.offset - read;
    out.set(patch.inserted.subarray(inserted, inserted + edit.insertLength), written);
    written += edit.insertLength;
    inserted += edit.insertLength;
    read = edit.offset + edit.deleteLength;
  }
  out.set(base.subarray(read), written);
  written += base.length - read;
  if (written !== patch.resultSize || inserted !== patch.inserted.length)
    throw new RangeError("patch result size mismatch");
  return out;
}

/** Base64 of large byte arrays without building one huge argument list. */
export function bytesToBase64(bytes: Uint8Array): string {
  const pieces: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += 0x8000)
    pieces.push(String.fromCharCode(...bytes.subarray(offset, offset + 0x8000)));
  return btoa(pieces.join(""));
}
