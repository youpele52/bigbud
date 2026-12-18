import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { PROVIDER_SEND_TURN_MAX_IMAGE_BYTES } from "@bigbud/contracts/orchestration/orchestration.provider.ts";

const run = promisify(execFile);
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

// Only convert ordinary, single-page screenshots. Never silently discard a document page or
// let a tiny compressed file ask the native decoder to allocate an unbounded raster.
function screenshotSize(data: Buffer) {
  if (data.length < 8 || data.length > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES) return;
  const little = data.readUInt16BE() === 0x4949;
  if (!little && data.readUInt16BE() !== 0x4d4d) return;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const short = (at: number) => view.getUint16(at, little);
  const long = (at: number) => view.getUint32(at, little);
  if (short(2) !== 42) return;
  const offset = long(4);
  if (offset < 8 || offset + 2 > data.length) return;
  const end = offset + 2 + short(offset) * 12;
  if (end + 4 > data.length || long(end) !== 0) return;
  let width = 0;
  let height = 0;
  for (let at = offset + 2; at < end; at += 12) {
    const tag = short(at);
    if (tag !== 256 && tag !== 257) continue;
    if (long(at + 4) !== 1) return;
    const type = short(at + 2);
    const value = type === 3 ? short(at + 8) : type === 4 ? long(at + 8) : 0;
    if (!value) return;
    if (tag === 256 && !width) width = value;
    else if (tag === 257 && !height) height = value;
    else return;
  }
  if (width && height && width * height <= 16_777_216) return { width, height };
}

/** Use only the verified snapshot bytes, never a user-supplied path. The original attachment,
 * its hash and the transcript remain unchanged. Other platforms retain the format error. */
export async function normalizeClaudeImage(
  attachment: { readonly mimeType: string },
  bytes: Buffer,
) {
  const original = { mimeType: attachment.mimeType, bytes };
  if (process.platform !== "darwin" || attachment.mimeType !== "image/tiff") return original;
  const size = screenshotSize(bytes);
  if (!size) return original;
  let dir: string | undefined;
  try {
    dir = await mkdtemp(join(tmpdir(), "provider-image-"));
    const input = join(dir, "snapshot.tiff");
    const output = join(dir, "snapshot.png");
    await writeFile(input, bytes, { mode: 0o600, flag: "wx" });
    await run("/usr/bin/sips", ["-s", "format", "png", input, "--out", output], {
      timeout: 5000,
      maxBuffer: 65536,
    });
    if ((await stat(output)).size > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES) return original;
    const png = await readFile(output);
    if (
      png.length < 33 ||
      !png.subarray(0, 8).equals(pngSignature) ||
      png.readUInt32BE(16) !== size.width ||
      png.readUInt32BE(20) !== size.height
    )
      return original;
    return { mimeType: "image/png", bytes: png };
  } catch {
    return original;
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
