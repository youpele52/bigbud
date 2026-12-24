import { RemoteAgentProtocolDecodeError } from "../remote-agent/remoteAgentProtocol.ts";
import { WireReader, WireWriter } from "../remote-agent/remoteAgentProtocol.codec.wire.ts";

export const WORKER_PROTOCOL_MAJOR = 1;
export const WORKER_PROTOCOL_MINOR = 0;
export const WORKER_MAX_MESSAGE_BYTES = 1024 * 1024;
export const WORKER_MAX_FRAME_BYTES = 64 * 1024;
export enum WorkerId {
  Delivery = 1,
  Maintenance = 2,
}
export enum WorkerMessageKind {
  Hello = 1,
  Request = 2,
  Response = 3,
}
export interface WorkerCapability {
  name: string;
  major: number;
  minor: number;
}
export interface WorkerEnvelope {
  protocolMajor: number;
  protocolMinor: number;
  worker: WorkerId;
  kind: WorkerMessageKind;
  generation: number;
  requestId: string;
  jsonPayload: Uint8Array;
  capabilities: WorkerCapability[];
  maxMessageBytes: number;
}
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

export function encodeWorkerFrame(envelope: WorkerEnvelope): Buffer {
  if (
    envelope.protocolMajor !== WORKER_PROTOCOL_MAJOR ||
    envelope.protocolMinor !== WORKER_PROTOCOL_MINOR ||
    ![WorkerId.Delivery, WorkerId.Maintenance].includes(envelope.worker) ||
    ![WorkerMessageKind.Hello, WorkerMessageKind.Request, WorkerMessageKind.Response].includes(
      envelope.kind,
    ) ||
    !Number.isSafeInteger(envelope.generation) ||
    envelope.generation <= 0 ||
    !envelope.requestId ||
    encoder.encode(envelope.requestId).length > 128 ||
    envelope.requestId.length > 128 ||
    hasControlCharacters(envelope.requestId) ||
    envelope.capabilities.length > 64 ||
    envelope.capabilities.some((item) => !item.name || item.name.length > 128 || item.major <= 0) ||
    envelope.maxMessageBytes <= 0 ||
    envelope.maxMessageBytes > WORKER_MAX_MESSAGE_BYTES ||
    envelope.jsonPayload.length > WORKER_MAX_MESSAGE_BYTES
  )
    throw new RangeError("invalid worker envelope");
  const writer = new WireWriter();
  writer.fieldUint(1, envelope.protocolMajor);
  writer.fieldUint(2, envelope.protocolMinor);
  writer.fieldUint(3, envelope.worker);
  writer.fieldUint(4, envelope.kind);
  writer.fieldUint(5, envelope.generation);
  writer.fieldString(6, envelope.requestId);
  writer.fieldBytes(7, envelope.jsonPayload);
  for (const capability of envelope.capabilities) {
    const item = new WireWriter();
    item.fieldString(1, capability.name);
    item.fieldUint(2, capability.major);
    item.fieldUint(3, capability.minor);
    writer.fieldMessage(8, item.finish());
  }
  writer.fieldUint(9, envelope.maxMessageBytes);
  const payload = writer.finish();
  if (payload.length > WORKER_MAX_FRAME_BYTES) throw new RangeError("worker frame exceeds maximum");
  const frame = Buffer.allocUnsafe(payload.length + 4);
  frame.writeUInt32BE(payload.length);
  frame.set(payload, 4);
  return frame;
}

export function decodeWorkerFrame(frame: Uint8Array): WorkerEnvelope {
  if (frame.length < 4)
    throw new RemoteAgentProtocolDecodeError("worker frame prefix is truncated");
  const length = new DataView(frame.buffer, frame.byteOffset, frame.byteLength).getUint32(0, false);
  if (length > WORKER_MAX_FRAME_BYTES || frame.length !== length + 4)
    throw new RemoteAgentProtocolDecodeError("worker frame length is invalid");
  const reader = new WireReader(frame.subarray(4));
  const values = new Map<number, number | string | Uint8Array>();
  const capabilities: WorkerCapability[] = [];
  while (!reader.done) {
    const { field, wireType } = reader.tag();
    if (field === 8) {
      if (wireType !== 2 || capabilities.length >= 64)
        throw new RemoteAgentProtocolDecodeError("worker capabilities are invalid");
      capabilities.push(decodeCapability(reader.bytesValue()));
      continue;
    }
    if (![1, 2, 3, 4, 5, 6, 7, 9].includes(field)) {
      reader.skip(wireType);
      continue;
    }
    if (values.has(field))
      throw new RemoteAgentProtocolDecodeError("worker envelope has duplicate fields");
    if (field === 6 || field === 7) {
      if (wireType !== 2)
        throw new RemoteAgentProtocolDecodeError("worker envelope field type is invalid");
      values.set(field, field === 6 ? reader.string() : reader.bytesValue());
    } else {
      if (wireType !== 0)
        throw new RemoteAgentProtocolDecodeError("worker envelope field type is invalid");
      values.set(field, reader.uint());
    }
  }
  const envelope: WorkerEnvelope = {
    protocolMajor: numberField(values, 1),
    protocolMinor: numberField(values, 2),
    worker: numberField(values, 3) as WorkerId,
    kind: numberField(values, 4) as WorkerMessageKind,
    generation: numberField(values, 5),
    requestId: stringField(values, 6),
    jsonPayload: bytesField(values, 7),
    capabilities,
    maxMessageBytes: numberField(values, 9),
  };
  if (
    envelope.protocolMajor !== WORKER_PROTOCOL_MAJOR ||
    envelope.protocolMinor > WORKER_PROTOCOL_MINOR ||
    ![WorkerId.Delivery, WorkerId.Maintenance].includes(envelope.worker) ||
    ![WorkerMessageKind.Hello, WorkerMessageKind.Request, WorkerMessageKind.Response].includes(
      envelope.kind,
    ) ||
    !Number.isSafeInteger(envelope.generation) ||
    envelope.generation <= 0 ||
    !envelope.requestId ||
    encoder.encode(envelope.requestId).length > 128 ||
    envelope.requestId.length > 128 ||
    hasControlCharacters(envelope.requestId) ||
    envelope.maxMessageBytes <= 0 ||
    envelope.maxMessageBytes > WORKER_MAX_MESSAGE_BYTES ||
    envelope.jsonPayload.length > envelope.maxMessageBytes ||
    capabilities.some(({ name, major }) => !name || name.length > 128 || major <= 0)
  )
    throw new RemoteAgentProtocolDecodeError("worker envelope is invalid or incompatible");
  return envelope;
}

export function parseWorkerJson<T>(payload: Uint8Array): T {
  try {
    return JSON.parse(decoder.decode(payload)) as T;
  } catch {
    throw new RemoteAgentProtocolDecodeError("worker payload is not valid UTF-8 JSON");
  }
}
export function encodeWorkerJson(value: unknown): Uint8Array {
  return encoder.encode(JSON.stringify(value));
}

function decodeCapability(bytes: Uint8Array): WorkerCapability {
  const reader = new WireReader(bytes);
  const fields = new Map<number, number | string>();
  while (!reader.done) {
    const { field, wireType } = reader.tag();
    if (![1, 2, 3].includes(field)) {
      reader.skip(wireType);
      continue;
    }
    if (fields.has(field))
      throw new RemoteAgentProtocolDecodeError("worker capability has duplicate fields");
    if (field === 1) {
      if (wireType !== 2)
        throw new RemoteAgentProtocolDecodeError("worker capability field type is invalid");
      fields.set(field, reader.string());
    } else {
      if (wireType !== 0)
        throw new RemoteAgentProtocolDecodeError("worker capability field type is invalid");
      fields.set(field, reader.uint());
    }
  }
  const name = fields.get(1);
  const major = fields.get(2);
  const minor = fields.get(3);
  if (
    typeof name !== "string" ||
    (major !== undefined && typeof major !== "number") ||
    (minor !== undefined && typeof minor !== "number") ||
    !name ||
    name.length > 128 ||
    (major ?? 0) <= 0
  )
    throw new RemoteAgentProtocolDecodeError("worker capability is invalid");
  return { name, major: major ?? 0, minor: minor ?? 0 };
}
function numberField(values: Map<number, number | string | Uint8Array>, field: number): number {
  const value = values.get(field);
  if (value === undefined) return 0;
  if (typeof value !== "number")
    throw new RemoteAgentProtocolDecodeError("worker numeric field is invalid");
  return value;
}
function stringField(values: Map<number, number | string | Uint8Array>, field: number): string {
  const value = values.get(field);
  if (typeof value !== "string")
    throw new RemoteAgentProtocolDecodeError("worker string field is missing");
  return value;
}
function bytesField(values: Map<number, number | string | Uint8Array>, field: number): Uint8Array {
  const value = values.get(field);
  if (value === undefined) return new Uint8Array();
  if (!(value instanceof Uint8Array))
    throw new RemoteAgentProtocolDecodeError("worker payload is invalid");
  return value;
}

function hasControlCharacters(value: string): boolean {
  return Array.from(value, (character) => character.codePointAt(0) ?? 0).some(
    (codePoint) => codePoint < 32 || (codePoint >= 127 && codePoint <= 159),
  );
}
