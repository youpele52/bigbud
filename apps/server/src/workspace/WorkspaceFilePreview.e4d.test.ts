import { afterEach, describe, expect, it, vi } from "vitest";

import {
  previewFromFullRead,
  PREVIEW_PARTS_MIN_JSON_BYTES,
} from "./WorkspaceFilePreview.fullRead.ts";
import {
  bindPreviewParts,
  holdPreviewText,
  PREVIEW_PARTS_MAX_HELD,
  previewPartsUsage,
  releasePreviewParts,
  releasePreviewPartsForOwner,
  takePreviewPart,
} from "./WorkspaceFilePreview.parts.ts";
import { decodeWorkspaceFile } from "./WorkspaceFileText.ts";

const ascii = (value: string) => new TextEncoder().encode(value);
const complete = (bytes: Uint8Array) =>
  ({ kind: "complete", bytes, sha256: "f".repeat(64), access: {} }) as const;
const guarded = () => ({ mode: "guarded", maxBytes: 1024 ** 3, patch: true }) as const;

afterEach(() => vi.useRealTimers());

describe("E4d parts delivery", () => {
  it("holds a large text for parts, served in order to its own connection only", async () => {
    const line = "0123456789abcdef\n";
    const text = line.repeat(Math.ceil((PREVIEW_PARTS_MIN_JSON_BYTES + 1) / line.length));
    const released = vi.fn();
    let taken = false;
    const preview = await previewFromFullRead(complete(ascii(text)), guarded, undefined, {
      parts: true,
      takeRelease: () => {
        taken = true;
        return released;
      },
    });
    expect(preview.contents).toBe("");
    expect(preview.truncated).toBe(false);
    expect(preview.edit).toEqual(guarded());
    const parts = preview.textParts!;
    expect(parts.chars).toBe(text.length);
    expect(taken).toBe(true);
    bindPreviewParts(parts.handle, "client:1");
    expect(takePreviewPart(parts.handle, 0, "client:2")).toEqual({ kind: "gone" });
    let joined = "";
    for (let index = 0; index < parts.count; index += 1) {
      const answer = takePreviewPart(parts.handle, index, "client:1");
      if (answer.kind !== "text") throw new Error(`part ${index} gone`);
      joined += answer.text;
      // The part just served can be asked again (a lost reply); an earlier one can't.
      expect(takePreviewPart(parts.handle, index, "client:1").kind).toBe("text");
      if (index > 0) expect(takePreviewPart(parts.handle, index - 1, "client:1").kind).toBe("gone");
    }
    expect(joined).toBe(text);
    expect(released).not.toHaveBeenCalled();
    releasePreviewParts(parts.handle, "client:1");
    expect(released).toHaveBeenCalledTimes(1);
  });

  it("keeps small texts inline even when parts are allowed", async () => {
    const preview = await previewFromFullRead(complete(ascii("small\n")), guarded, undefined, {
      parts: true,
    });
    expect(preview).toMatchObject({ contents: "small\n", truncated: false });
    expect(preview.textParts).toBeUndefined();
  });

  it("splits long pieces at code point boundaries and drops idle texts", () => {
    vi.useFakeTimers();
    const released = vi.fn();
    const before = previewPartsUsage().held;
    // A surrogate pair straddles the 3-character part boundary.
    const held = holdPreviewText(["ab😀cd"], released, 3);
    bindPreviewParts(held.handle, "c");
    const texts: string[] = [];
    for (let index = 0; index < held.count; index += 1) {
      const answer = takePreviewPart(held.handle, index, "c");
      if (answer.kind === "text") texts.push(answer.text);
    }
    expect(texts.join("")).toBe("ab😀cd");
    expect(texts.every((part) => !/[\uD800-\uDBFF]$/.test(part))).toBe(true);
    vi.advanceTimersByTime(60_000);
    expect(released).toHaveBeenCalledTimes(1);
    expect(previewPartsUsage().held).toBe(before);
  });
});

describe("E4d held texts per connection (review)", () => {
  it("drops a closed connection's texts and evicts only the requester's own", () => {
    const releases: Record<string, ReturnType<typeof vi.fn<() => void>>> = {};
    const hold = (owner: string, name: string) => {
      releases[name] = vi.fn<() => void>();
      const { handle } = holdPreviewText(["text"], releases[name]);
      bindPreviewParts(handle, owner);
      return handle;
    };
    const other = hold("client:b", "b0");
    const mine = Array.from({ length: PREVIEW_PARTS_MAX_HELD + 1 }, (_, i) =>
      hold("client:a", `a${i}`),
    );
    // A's ninth text evicted A's oldest, never B's.
    expect(releases.a0).toHaveBeenCalledTimes(1);
    expect(releases.b0).not.toHaveBeenCalled();
    expect(takePreviewPart(other, 0, "client:b").kind).toBe("text");
    releasePreviewPartsForOwner("client:a");
    for (let i = 1; i <= PREVIEW_PARTS_MAX_HELD; i += 1)
      expect(releases[`a${i}`]).toHaveBeenCalledTimes(1);
    expect(takePreviewPart(mine.at(-1)!, 0, "client:a").kind).toBe("gone");
    releasePreviewPartsForOwner("client:b");
  });

  it("drops a text never bound to a connection after 10 s", () => {
    vi.useFakeTimers();
    const released = vi.fn();
    holdPreviewText(["text"], released);
    vi.advanceTimersByTime(10_000);
    expect(released).toHaveBeenCalledTimes(1);
  });
});

describe("E4d reopen with encoding", () => {
  const cyrillic = Uint8Array.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2, 0x0a]); // "Привет" in 1251

  it("decodes strictly with the chosen encoding, read only when the app can't write it", async () => {
    expect(decodeWorkspaceFile(cyrillic, { complete: true })).toEqual({ kind: "unknownEncoding" });
    const preview = await previewFromFullRead(complete(cyrillic), guarded, undefined, {
      encoding: "windows-1251",
    });
    expect(preview.contents).toBe("Привет\n");
    expect(preview.textFormat).toMatchObject({ encoding: "windows-1251", lossless: false });
    expect(preview.edit).toMatchObject({ mode: "readOnly", reason: "encodingNotSaveable" });
  });

  it("stays editable for a saveable encoding that round-trips", async () => {
    const latin = Uint8Array.from([0x63, 0x61, 0x66, 0xe9, 0x0a]);
    const preview = await previewFromFullRead(complete(latin), guarded, undefined, {
      encoding: "windows-1252",
    });
    expect(preview).toMatchObject({ contents: "café\n", edit: guarded() });
    expect(preview.textFormat).toMatchObject({ encoding: "windows-1252", lossless: true });
  });

  it("reports bytes that aren't valid in the chosen encoding as encodingInvalid", async () => {
    const preview = await previewFromFullRead(complete(cyrillic), guarded, undefined, {
      encoding: "utf-8",
    });
    expect(preview).toMatchObject({
      contents: "",
      truncated: true,
      edit: { mode: "readOnly", reason: "encodingInvalid" },
    });
  });

  it("recognises a BOM that matches the chosen encoding", () => {
    const le = Uint8Array.from([0xff, 0xfe, 0x68, 0x00, 0x69, 0x00]);
    expect(decodeWorkspaceFile(le, { complete: true, encoding: "utf-16le" })).toMatchObject({
      kind: "text",
      contents: "hi",
      format: { encoding: "utf-16le", bom: true, lossless: true },
    });
  });
});
