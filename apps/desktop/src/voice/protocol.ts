import { TextDecoder } from "node:util";

export const maxVoiceFrameBytes = 1024 * 1024;
export function preloadRequest(model: string) {
  return { type: "preload", model } as const;
}
const decoder = new TextDecoder("utf-8", { fatal: true });
export function encodeVoiceFrame(message: object): Buffer {
  const json = Buffer.from(JSON.stringify(message));
  const header = [10];
  let size = json.length;
  while (size >= 128) {
    header.push((size & 127) | 128);
    size >>>= 7;
  }
  header.push(size);
  const length = header.length + json.length;
  if (length > maxVoiceFrameBytes) throw new Error("Voice frame too large");
  const frame = Buffer.allocUnsafe(length + 4);
  frame.writeUInt32LE(length);
  frame.set(header, 4);
  json.copy(frame, 4 + header.length);
  return frame;
}
function decodeVoiceFrame(frame: Buffer): Record<string, unknown> {
  if (frame[0] !== 10) throw new Error("Invalid voice envelope");
  let length = 0;
  for (let offset = 1; offset <= 3; offset++) {
    const byte = frame[offset];
    if (byte === undefined) break;
    length |= (byte & 127) << (7 * (offset - 1));
    if (byte < 128) {
      if (length !== frame.length - offset - 1) break;
      const event: unknown = JSON.parse(decoder.decode(frame.subarray(offset + 1)));
      if (
        !event ||
        typeof event !== "object" ||
        !("type" in event) ||
        typeof event.type !== "string"
      )
        break;
      return event as Record<string, unknown>;
    }
  }
  throw new Error("Invalid voice message");
}
export class VoiceFrames {
  private target = Buffer.alloc(4);
  private offset = 0;
  private header = true;
  push(data: Buffer, receive: (value: Record<string, unknown>) => void) {
    let pos = 0;
    while (pos < data.length) {
      const count = data.copy(this.target, this.offset, pos);
      this.offset += count;
      pos += count;
      if (this.offset !== this.target.length) continue;
      const completed = this.target;
      this.offset = 0;
      if (this.header) {
        const size = completed.readUInt32LE();
        if (size < 3 || size > maxVoiceFrameBytes) throw new Error("Invalid voice frame length");
        this.target = Buffer.allocUnsafe(size);
        this.header = false;
      } else {
        this.target = Buffer.alloc(4);
        this.header = true;
        receive(decodeVoiceFrame(completed));
      }
    }
  }
}
