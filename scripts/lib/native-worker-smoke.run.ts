import { spawnSync } from "node:child_process";

import type { NativeWorkerName } from "./native-worker-smoke.ts";

/** Minimal codec for the hello exchange in protocol/delivery/worker.proto. */
const MAX_FRAME_BYTES = 64 * 1024;
const PROTOCOL_MAJOR = 1;
const PROTOCOL_MINOR = 0;
const WORKER_ID: Record<NativeWorkerName, number> = {
  "bigbud-delivery": 1,
  "bigbud-maintenance": 2,
};
const WORKER_CAPABILITY: Record<NativeWorkerName, string> = {
  "bigbud-delivery": "delivery.v1",
  "bigbud-maintenance": "maintenance.v1",
};

type ScalarFields = Map<number, number | Buffer>;
interface DecodedFields {
  readonly scalars: ScalarFields;
  readonly capabilities: ReadonlyArray<Buffer>;
}

function encodeVarint(value: number): Buffer {
  const bytes: number[] = [];
  let remainder = value;
  while (remainder >= 0x80) {
    bytes.push((remainder & 0x7f) | 0x80);
    remainder = Math.floor(remainder / 0x80);
  }
  bytes.push(remainder);
  return Buffer.from(bytes);
}

function encodeIntegerField(field: number, value: number): Buffer {
  return Buffer.concat([encodeVarint((field << 3) | 0), encodeVarint(value)]);
}

function encodeBytesField(field: number, value: Uint8Array): Buffer {
  const bytes = Buffer.from(value);
  return Buffer.concat([encodeVarint((field << 3) | 2), encodeVarint(bytes.length), bytes]);
}

function encodeCapability(name: string): Buffer {
  const capability = Buffer.concat([
    encodeBytesField(1, Buffer.from(name)),
    encodeIntegerField(2, 1),
    encodeIntegerField(3, name === "delivery.v1" ? 1 : 0),
  ]);
  return encodeBytesField(8, capability);
}

function encodeHello(name: NativeWorkerName): Buffer {
  const payload = Buffer.concat([
    encodeIntegerField(1, PROTOCOL_MAJOR),
    encodeIntegerField(2, PROTOCOL_MINOR),
    encodeIntegerField(3, WORKER_ID[name]),
    encodeIntegerField(4, 1),
    encodeIntegerField(5, 1),
    encodeBytesField(6, Buffer.from("artifact-smoke-test")),
    encodeCapability(WORKER_CAPABILITY[name]),
    encodeIntegerField(9, MAX_FRAME_BYTES),
  ]);
  const prefix = Buffer.alloc(4);
  prefix.writeUInt32BE(payload.length);
  return Buffer.concat([prefix, payload]);
}

function readVarint(
  bytes: Buffer,
  offset: number,
): { readonly value: number; readonly next: number } {
  let value = 0;
  let shift = 0;
  let cursor = offset;
  while (cursor < bytes.length && shift < 53) {
    const part = bytes[cursor++]!;
    value += (part & 0x7f) * 2 ** shift;
    if ((part & 0x80) === 0) return { value, next: cursor };
    shift += 7;
  }
  throw new Error("Native protocol handshake contains an invalid varint");
}

function readBytes(
  bytes: Buffer,
  offset: number,
): { readonly value: Buffer; readonly next: number } {
  const length = readVarint(bytes, offset);
  const end = length.next + length.value;
  if (end > bytes.length) throw new Error("Native protocol handshake field is truncated");
  return { value: bytes.subarray(length.next, end), next: end };
}

function decodeFields(bytes: Buffer): DecodedFields {
  const scalars: ScalarFields = new Map();
  const capabilities: Buffer[] = [];
  let offset = 0;
  while (offset < bytes.length) {
    const tag = readVarint(bytes, offset);
    offset = tag.next;
    const field = Math.floor(tag.value / 8);
    const wireType = tag.value & 7;
    if (!field) throw new Error("Native protocol handshake contains an invalid field");
    if (wireType === 0) {
      const value = readVarint(bytes, offset);
      offset = value.next;
      if (field <= 9 && field !== 8) {
        if (scalars.has(field)) throw new Error("Native protocol handshake has duplicate fields");
        scalars.set(field, value.value);
      }
    } else if (wireType === 2) {
      const value = readBytes(bytes, offset);
      offset = value.next;
      if (field === 8) {
        capabilities.push(value.value);
      } else if (field <= 9) {
        if (scalars.has(field)) throw new Error("Native protocol handshake has duplicate fields");
        scalars.set(field, value.value);
      }
    } else if (wireType === 1 || wireType === 5) {
      offset += wireType === 1 ? 8 : 4;
      if (offset > bytes.length) throw new Error("Native protocol handshake field is truncated");
    } else {
      throw new Error("Native protocol handshake uses an unknown wire type");
    }
  }
  return { scalars, capabilities };
}

function decodeCapability(bytes: Buffer): {
  readonly name: string;
  readonly major: number;
  readonly minor: number;
} {
  const fields = decodeFields(bytes).scalars;
  const name = fields.get(1);
  const major = fields.get(2);
  if (!Buffer.isBuffer(name) || typeof major !== "number") {
    throw new Error("Native protocol handshake capability is malformed");
  }
  return {
    name: new TextDecoder("utf-8", { fatal: true }).decode(name),
    major,
    minor: integerField(fields, 3),
  };
}

function integerField(fields: ScalarFields, field: number): number {
  const value = fields.get(field);
  if (value === undefined) return 0;
  if (typeof value !== "number")
    throw new Error(`Native protocol integer field ${field} is malformed`);
  return value;
}

function textField(fields: ScalarFields, field: number): string {
  const value = fields.get(field);
  if (!Buffer.isBuffer(value)) throw new Error(`Native protocol text field ${field} is missing`);
  return new TextDecoder("utf-8", { fatal: true }).decode(value);
}

function verify(binaryPath: string, name: NativeWorkerName): void {
  const args = name === "bigbud-maintenance" ? ["--owner-generation", "1"] : [];
  const result = spawnSync(binaryPath, args, {
    input: encodeHello(name),
    timeout: 5_000,
    windowsHide: true,
    env: {
      PATH: process.env.PATH ?? "",
      ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
    },
  });
  if (result.error) throw new Error(`${name} could not start: ${result.error.message}`);
  if (result.status !== 0 || result.signal !== null) {
    throw new Error(`${name} exited before completing its native protocol handshake`);
  }

  const output = result.stdout;
  if (output.length < 4) throw new Error(`${name} returned no native protocol handshake`);
  const frameLength = output.readUInt32BE(0);
  if (frameLength <= 0 || frameLength > MAX_FRAME_BYTES || frameLength + 4 !== output.length) {
    throw new Error(`${name} returned an invalid native protocol handshake frame`);
  }
  const { scalars, capabilities } = decodeFields(output.subarray(4));
  const payload = scalars.get(7);
  if (
    integerField(scalars, 1) !== PROTOCOL_MAJOR ||
    integerField(scalars, 2) > PROTOCOL_MINOR ||
    integerField(scalars, 3) !== WORKER_ID[name] ||
    integerField(scalars, 4) !== 1 ||
    integerField(scalars, 5) !== 1 ||
    textField(scalars, 6) !== "artifact-smoke-test" ||
    (payload !== undefined && (!Buffer.isBuffer(payload) || payload.length !== 0)) ||
    integerField(scalars, 9) !== MAX_FRAME_BYTES ||
    !capabilities
      .map(decodeCapability)
      .some(
        (capability) =>
          capability.name === WORKER_CAPABILITY[name] &&
          capability.major === 1 &&
          capability.minor >= (name === "bigbud-delivery" ? 1 : 0),
      )
  ) {
    throw new Error(`${name} returned an incompatible native protocol handshake`);
  }
}

const [binaryPath, name] = process.argv.slice(2) as [string | undefined, string | undefined];
if (!binaryPath || (name !== "bigbud-maintenance" && name !== "bigbud-delivery")) {
  throw new Error("Expected a worker binary path and supported worker name");
}
verify(binaryPath, name);
