import { createHmac, timingSafeEqual } from "node:crypto";
import type { Socket } from "node:net";

/**
 * Framing and HMAC challenge-response shared by the same-user loopback control channels
 * (desktop ownership handoff and the Windows backend drain). The secret never crosses the
 * wire: each side proves it with an HMAC over a per-connection challenge, and `domain`
 * separates the channels so a MAC for one can never be replayed against the other.
 *
 * @module loopbackControl.frames
 */
export const LOOPBACK_CONTROL_MAX_FRAME = 8192;

function signature(domain: string, secret: string, challenge: string, payload: string): string {
  return createHmac("sha256", secret).update(`${domain}\0${challenge}\0${payload}`).digest("hex");
}

/** Verifies one signed envelope and returns its payload text. */
export function authenticatedPayload(
  domain: string,
  secret: string,
  challenge: string,
  raw: string,
): string {
  const envelope = JSON.parse(raw) as { payload?: unknown; mac?: unknown };
  if (
    typeof envelope.payload !== "string" ||
    typeof envelope.mac !== "string" ||
    !/^[a-f0-9]{64}$/.test(envelope.mac)
  )
    throw new Error("owner_unverified");
  const expected = signature(domain, secret, challenge, envelope.payload);
  if (!timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(envelope.mac, "hex")))
    throw new Error("owner_unverified");
  return envelope.payload;
}

export function signedEnvelope(domain: string, secret: string, challenge: string, value: unknown) {
  const payload = JSON.stringify(value);
  return { payload, mac: signature(domain, secret, challenge, payload) };
}

/** Writes one length-prefixed JSON frame. */
export function sendFrame(socket: Socket, value: unknown): void {
  const bytes = Buffer.from(JSON.stringify(value));
  if (bytes.length > LOOPBACK_CONTROL_MAX_FRAME) throw new Error("control_frame_too_large");
  const header = Buffer.alloc(4);
  header.writeUInt32BE(bytes.length);
  socket.write(Buffer.concat([header, bytes]));
}

/** Reads at most two bounded length-prefixed frames: a challenge/request and its reply. */
export async function* readFrames(socket: Socket): AsyncGenerator<string> {
  let buffered = Buffer.alloc(0);
  let count = 0;
  for await (const chunk of socket) {
    buffered = Buffer.concat([buffered, Buffer.from(chunk)]);
    if (buffered.length > LOOPBACK_CONTROL_MAX_FRAME * 2 + 8)
      throw new Error("control_frame_too_large");
    while (buffered.length >= 4) {
      const size = buffered.readUInt32BE();
      if (size === 0 || size > LOOPBACK_CONTROL_MAX_FRAME || count >= 2)
        throw new Error("invalid_control_frame");
      if (buffered.length < size + 4) break;
      const raw = buffered.subarray(4, size + 4).toString("utf8");
      buffered = buffered.subarray(size + 4);
      count++;
      yield raw;
    }
  }
  if (buffered.length) throw new Error("truncated_control_frame");
}
