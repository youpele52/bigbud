import { RemoteAgentProtocolDecodeError } from "./remoteAgentProtocol.ts";

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: true });

export class WireWriter {
  readonly bytes: number[] = [];

  fieldBytes(field: number, value: Uint8Array): void {
    if (value.length === 0) return;
    this.tag(field, 2);
    this.varint(value.length);
    // Avoid exceeding JavaScript's argument limit for valid near-1 MiB frames.
    for (let offset = 0; offset < value.length; offset += 8_192) {
      this.bytes.push(...value.subarray(offset, offset + 8_192));
    }
  }

  fieldString(field: number, value: string): void {
    this.fieldBytes(field, textEncoder.encode(value));
  }

  /** Repeated scalar elements retain empty values rather than protobuf defaults. */
  fieldRepeatedString(field: number, value: string): void {
    if (value.length > 0) this.fieldString(field, value);
    else {
      this.tag(field, 2);
      this.varint(0);
    }
  }

  fieldMessage(field: number, value: Uint8Array): void {
    this.fieldRepeatedMessage(field, value);
  }

  /** Repeated bytes elements retain empty values rather than protobuf defaults. */
  fieldRepeatedBytes(field: number, value: Uint8Array): void {
    if (value.length > 0) this.fieldBytes(field, value);
    else {
      this.tag(field, 2);
      this.varint(0);
    }
  }

  /** Repeated message elements retain empty values rather than protobuf defaults. */
  fieldRepeatedMessage(field: number, value: Uint8Array): void {
    if (value.length > 0) this.fieldBytes(field, value);
    else {
      this.tag(field, 2);
      this.varint(0);
    }
  }

  fieldBool(field: number, value: boolean): void {
    if (!value) return;
    this.tag(field, 0);
    this.varint(1);
  }

  fieldInt64(field: number, value: bigint): void {
    if (value < -(1n << 63n) || value > (1n << 63n) - 1n) {
      throw new RangeError("protobuf int64 is out of range");
    }
    this.tag(field, 0);
    this.varintBigInt(BigInt.asUintN(64, value));
  }

  fieldFixed32(field: number, value: number): void {
    if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) {
      throw new RangeError(`protobuf fixed32 is out of range: ${value}`);
    }
    this.tag(field, 5);
    this.bytes.push(
      value & 0xff,
      (value >>> 8) & 0xff,
      (value >>> 16) & 0xff,
      (value >>> 24) & 0xff,
    );
  }

  fieldPackedFixed32(field: number, values: ReadonlyArray<number>): void {
    if (values.length === 0) return;
    this.tag(field, 2);
    this.varint(values.length * 4);
    for (const value of values) {
      if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) {
        throw new RangeError(`protobuf fixed32 is out of range: ${value}`);
      }
      this.bytes.push(
        value & 0xff,
        (value >>> 8) & 0xff,
        (value >>> 16) & 0xff,
        (value >>> 24) & 0xff,
      );
    }
  }

  /** A proto3 `optional bool`: present `false` is written, absent (`undefined`) is not. */
  fieldOptionalBool(field: number, value: boolean | undefined): void {
    if (value === undefined) return;
    this.tag(field, 0);
    this.varint(value ? 1 : 0);
  }

  /** A proto3 `optional uint64`: present `0` is written, absent (`undefined`) is not. */
  fieldOptionalUint(field: number, value: number | undefined): void {
    if (value === undefined) return;
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new RangeError(`protobuf uint must be a non-negative safe integer: ${value}`);
    }
    this.tag(field, 0);
    this.varint(value);
  }

  fieldUint(field: number, value: number): void {
    if (value === 0) return;
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new RangeError(`protobuf uint must be a non-negative safe integer: ${value}`);
    }
    this.tag(field, 0);
    this.varint(value);
  }

  finish(): Uint8Array {
    return Uint8Array.from(this.bytes);
  }

  private tag(field: number, wireType: number): void {
    this.varint(field * 8 + wireType);
  }

  private varint(value: number): void {
    let remaining = value;
    while (remaining >= 128) {
      this.bytes.push((remaining % 128) | 128);
      remaining = Math.floor(remaining / 128);
    }
    this.bytes.push(remaining);
  }

  private varintBigInt(value: bigint): void {
    let remaining = value;
    while (remaining >= 128n) {
      this.bytes.push(Number(remaining & 0x7fn) | 0x80);
      remaining >>= 7n;
    }
    this.bytes.push(Number(remaining));
  }
}

export class WireReader {
  private offset = 0;

  constructor(readonly bytes: Uint8Array) {}

  get done(): boolean {
    return this.offset === this.bytes.length;
  }

  tag(): { readonly field: number; readonly wireType: number } {
    const value = this.uint();
    const field = Math.floor(value / 8);
    const wireType = value % 8;
    if (field <= 0) throw new RemoteAgentProtocolDecodeError("protobuf field number is invalid");
    return { field, wireType };
  }

  bytesValue(): Uint8Array {
    const length = this.uint();
    if (length > this.bytes.length - this.offset) {
      throw new RemoteAgentProtocolDecodeError("protobuf length-delimited field exceeds frame");
    }
    const value = this.bytes.slice(this.offset, this.offset + length);
    this.offset += length;
    return value;
  }

  string(): string {
    try {
      return textDecoder.decode(this.bytesValue());
    } catch {
      throw new RemoteAgentProtocolDecodeError("protobuf string is not valid UTF-8");
    }
  }

  int64(): bigint {
    let value = 0n;
    for (let index = 0; index < 10; index += 1) {
      if (this.offset >= this.bytes.length) {
        throw new RemoteAgentProtocolDecodeError("protobuf int64 varint is truncated");
      }
      const byte = this.bytes[this.offset++]!;
      if (index === 9 && byte > 1) {
        throw new RemoteAgentProtocolDecodeError("protobuf int64 varint overflows 64 bits");
      }
      value |= BigInt(byte & 0x7f) << BigInt(index * 7);
      if ((byte & 0x80) === 0) return BigInt.asIntN(64, value);
    }
    throw new RemoteAgentProtocolDecodeError("protobuf int64 varint is too long");
  }

  fixed32(): number {
    if (this.bytes.length - this.offset < 4) {
      throw new RemoteAgentProtocolDecodeError("protobuf fixed32 field is truncated");
    }
    const value = new DataView(this.bytes.buffer, this.bytes.byteOffset + this.offset, 4).getUint32(
      0,
      true,
    );
    this.offset += 4;
    return value;
  }

  uint(): number {
    let value = 0;
    let multiplier = 1;
    for (let index = 0; index < 10; index += 1) {
      if (this.offset >= this.bytes.length) {
        throw new RemoteAgentProtocolDecodeError("protobuf varint is truncated");
      }
      const byte = this.bytes[this.offset++]!;
      value += (byte & 0x7f) * multiplier;
      if (value > Number.MAX_SAFE_INTEGER) {
        throw new RemoteAgentProtocolDecodeError("protobuf integer exceeds safe range");
      }
      if ((byte & 0x80) === 0) return value;
      multiplier *= 128;
    }
    throw new RemoteAgentProtocolDecodeError("protobuf varint is too long");
  }

  skip(wireType: number): void {
    if (wireType === 0) {
      this.uint();
      return;
    }
    const byteLength = wireType === 1 ? 8 : wireType === 5 ? 4 : undefined;
    if (byteLength !== undefined) {
      if (byteLength > this.bytes.length - this.offset) {
        throw new RemoteAgentProtocolDecodeError("protobuf fixed field exceeds frame");
      }
      this.offset += byteLength;
      return;
    }
    if (wireType === 2) {
      this.bytesValue();
      return;
    }
    throw new RemoteAgentProtocolDecodeError(`unsupported protobuf wire type ${wireType}`);
  }
}

export function decodeMessage(
  bytes: Uint8Array,
  visit: (field: number, wireType: number, reader: WireReader) => void,
): void {
  const reader = new WireReader(bytes);
  while (!reader.done) {
    const { field, wireType } = reader.tag();
    visit(field, wireType, reader);
  }
}

export function requireWireType(actual: number, expected: number): void {
  if (actual !== expected) {
    throw new RemoteAgentProtocolDecodeError(
      `protobuf field has wire type ${actual}, expected ${expected}`,
    );
  }
}
