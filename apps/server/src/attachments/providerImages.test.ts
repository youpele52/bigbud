import { describe, expect, it } from "vitest";
import { normalizeClaudeImage } from "./providerImages.ts";

// One uncompressed, 8-bit grayscale pixel with a classic little-endian TIFF directory.
function screenshot() {
  const data = Buffer.alloc(123);
  data.write("II");
  data.writeUInt16LE(42, 2);
  data.writeUInt32LE(8, 4);
  data.writeUInt16LE(9, 8);
  const tags = [
    [256, 1],
    [257, 1],
    [258, 8],
    [259, 1],
    [262, 1],
    [273, 122],
    [277, 1],
    [278, 1],
    [279, 1],
  ] as const;
  tags.forEach(([tag, value], i) => {
    const offset = 10 + i * 12;
    data.writeUInt16LE(tag, offset);
    data.writeUInt16LE(tag === 273 ? 4 : 3, offset + 2);
    data.writeUInt32LE(1, offset + 4);
    data.writeUInt32LE(value, offset + 8);
  });
  data[122] = 128;
  return data;
}

const attachment = { mimeType: "image/tiff" };
describe("provider screenshot preparation", () => {
  it.runIf(process.platform === "darwin")(
    "converts a real TIFF without changing its original bytes",
    async () => {
      const source = screenshot();
      const result = await normalizeClaudeImage(attachment, source);
      expect(result.mimeType).toBe("image/png");
      expect(result.bytes.subarray(1, 4).toString()).toBe("PNG");
      expect(source).toEqual(screenshot());
      expect(attachment.mimeType).toBe("image/tiff");
    },
  );
  it("preserves supported formats and rejects unsafe or multi-page TIFFs without truncating them", async () => {
    const pages = screenshot();
    pages.writeUInt32LE(8, 118);
    const huge = screenshot();
    huge.writeUInt16LE(65535, 18);
    huge.writeUInt16LE(65535, 30);
    for (const data of [pages, huge, Buffer.from("II"), screenshot().subarray(0, 25)]) {
      const result = await normalizeClaudeImage(attachment, data);
      expect(result.bytes).toBe(data);
      expect(result.mimeType).toBe("image/tiff");
    }
    const png = Buffer.from([1, 2, 3]);
    expect((await normalizeClaudeImage({ mimeType: "image/png" }, png)).bytes).toBe(png);
  });
});
