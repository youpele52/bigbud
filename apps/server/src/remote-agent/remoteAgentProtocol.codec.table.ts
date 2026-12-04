import type { RemoteAgentFrame } from "./remoteAgentProtocol.ts";
import { RemoteAgentProtocolDecodeError } from "./remoteAgentProtocol.ts";
import { decodeMessage, requireWireType, WireWriter } from "./remoteAgentProtocol.codec.wire.ts";

/**
 * Table-driven protobuf codec for flat frame families (paste staging, search, PTY lifecycle).
 * `uint` also covers enums; `int64` preserves signed 64-bit values as bigint; `packedFixed32`
 * and `byteArrays` cover their protobuf repeated forms. `repeated` is a repeated embedded message;
 * `message` decodes absent fields to defaults while `optionalMessage` preserves absence.
 */
export type TableFieldKind =
  | "string"
  | "uint"
  | "int64"
  | "fixed32"
  | "packedFixed32"
  | "bool"
  | "bytes"
  | "byteArrays"
  | "strings"
  | { readonly repeated: TableSchema }
  | { readonly message: TableSchema }
  | { readonly optionalMessage: TableSchema };
export type TableSchema = ReadonlyArray<
  readonly [field: number, key: string, kind: TableFieldKind]
>;
export type TableFrames<Type extends string> = ReadonlyArray<
  readonly [frameField: number, type: Type, schema: TableSchema]
>;

const emptyValue = (kind: TableFieldKind): unknown =>
  kind === "string"
    ? ""
    : kind === "uint" || kind === "fixed32"
      ? 0
      : kind === "int64"
        ? 0n
        : kind === "bool"
          ? false
          : kind === "bytes"
            ? new Uint8Array()
            : typeof kind === "object" && "optionalMessage" in kind
              ? undefined
              : typeof kind === "object" && "message" in kind
                ? decodeTableMessage(kind.message, new Uint8Array())
                : [];

export function encodeTableMessage(
  schema: TableSchema,
  value: Record<string, unknown>,
): Uint8Array {
  const writer = new WireWriter();
  for (const [field, key, kind] of schema) {
    const entry = value[key];
    if (kind === "string") writer.fieldString(field, entry as string);
    else if (kind === "uint") writer.fieldUint(field, entry as number);
    else if (kind === "int64") writer.fieldInt64(field, entry as bigint);
    else if (kind === "fixed32") writer.fieldFixed32(field, entry as number);
    else if (kind === "packedFixed32")
      writer.fieldPackedFixed32(field, entry as ReadonlyArray<number>);
    else if (kind === "bool") writer.fieldBool(field, entry as boolean);
    else if (kind === "bytes") writer.fieldBytes(field, entry as Uint8Array);
    else if (kind === "byteArrays") {
      for (const element of entry as ReadonlyArray<Uint8Array>)
        writer.fieldRepeatedBytes(field, element);
    } else if (kind === "strings") {
      for (const element of entry as ReadonlyArray<string>)
        writer.fieldRepeatedString(field, element);
    } else if ("optionalMessage" in kind) {
      if (entry !== undefined) {
        writer.fieldRepeatedMessage(
          field,
          encodeTableMessage(kind.optionalMessage, entry as Record<string, unknown>),
        );
      }
    } else if ("message" in kind) {
      if (entry !== undefined) {
        writer.fieldRepeatedMessage(
          field,
          encodeTableMessage(kind.message, entry as Record<string, unknown>),
        );
      }
    } else {
      for (const element of entry as ReadonlyArray<Record<string, unknown>>) {
        // Repeated elements keep their slot even when every field is a default (as prost does).
        writer.fieldRepeatedMessage(field, encodeTableMessage(kind.repeated, element));
      }
    }
  }
  return writer.finish();
}

export function decodeTableMessage(
  schema: TableSchema,
  bytes: Uint8Array,
): Record<string, unknown> {
  const value: Record<string, unknown> = {};
  for (const [, key, kind] of schema) {
    const empty = emptyValue(kind);
    if (empty !== undefined) value[key] = empty;
  }
  decodeMessage(bytes, (field, wireType, reader) => {
    const entry = schema.find(([candidate]) => candidate === field);
    if (!entry) return reader.skip(wireType);
    const [, key, kind] = entry;
    const expectedWireType =
      kind === "uint" || kind === "int64" || kind === "bool" ? 0 : kind === "fixed32" ? 5 : 2;
    requireWireType(wireType, expectedWireType);
    if (kind === "string") value[key] = reader.string();
    else if (kind === "uint") value[key] = reader.uint();
    else if (kind === "int64") value[key] = reader.int64();
    else if (kind === "fixed32") value[key] = reader.fixed32();
    else if (kind === "packedFixed32") {
      const packed = reader.bytesValue();
      if (packed.length % 4 !== 0)
        throw new RemoteAgentProtocolDecodeError(
          "packed fixed32 byte length is not divisible by four",
        );
      const view = new DataView(packed.buffer, packed.byteOffset, packed.byteLength);
      for (let offset = 0; offset < packed.length; offset += 4) {
        (value[key] as number[]).push(view.getUint32(offset, true));
      }
    } else if (kind === "bool") value[key] = reader.uint() !== 0;
    else if (kind === "bytes") value[key] = reader.bytesValue();
    else if (kind === "byteArrays") (value[key] as Uint8Array[]).push(reader.bytesValue());
    else if (kind === "strings") (value[key] as unknown[]).push(reader.string());
    else if ("optionalMessage" in kind)
      value[key] = decodeTableMessage(kind.optionalMessage, reader.bytesValue());
    else if ("message" in kind) value[key] = decodeTableMessage(kind.message, reader.bytesValue());
    else (value[key] as unknown[]).push(decodeTableMessage(kind.repeated, reader.bytesValue()));
  });
  return value;
}

/**
 * Additive scalar fields on an existing message: encodes only the listed fields (absent keys use
 * protobuf defaults), to be appended after the message's legacy, lower-numbered fields.
 */
export function encodeTableExtension(schema: TableSchema, value: object): Uint8Array {
  const record = value as Record<string, unknown>;
  const filled: Record<string, unknown> = {};
  for (const [, key, kind] of schema) filled[key] = record[key] ?? emptyValue(kind);
  return encodeTableMessage(schema, filled);
}

/**
 * Decodes additive scalar (`string`, `uint`, `bool`) fields, keeping only non-default values so
 * frames from older peers decode exactly as before.
 */
export function decodeTableExtension(
  schema: TableSchema,
  bytes: Uint8Array,
): Record<string, unknown> {
  const decoded = decodeTableMessage(schema, bytes);
  const value: Record<string, unknown> = {};
  for (const [, key] of schema) {
    const entry = decoded[key];
    if (entry !== "" && entry !== 0 && entry !== false) value[key] = entry;
  }
  return value;
}

export function encodeTableFrame<Type extends string>(
  frames: TableFrames<Type>,
  frame: RemoteAgentFrame,
): { readonly field: number; readonly value: Uint8Array } | undefined {
  const entry = frames.find(([, type]) => type === frame.type);
  if (!entry) return undefined;
  const [field, , schema] = entry;
  return {
    field,
    value: encodeTableMessage(schema, frame.value as unknown as Record<string, unknown>),
  };
}

export function decodeTableFrame<Type extends string>(
  frames: TableFrames<Type>,
  field: number,
  bytes: Uint8Array,
): { readonly type: Type; readonly value: Record<string, unknown> } | undefined {
  const entry = frames.find(([frameField]) => frameField === field);
  if (!entry) return undefined;
  const [, type, schema] = entry;
  return { type, value: decodeTableMessage(schema, bytes) };
}
