import {
  decodeMessage,
  requireWireType,
  type WireReader,
} from "../remote-agent/remoteAgentProtocol.codec.wire.ts";
import { bytesValue, invalid, stringValue, uintValue } from "./sshOwnerClient.codec.wire.ts";

/**
 * Nested rows of the W7 `SystemStatusSample` (Reply 101; v1.system_status.proto).
 * Each row refuses unknown or repeated fields and enforces the owner's bounds.
 *
 * @module sshOwnerClient.codec.systemStatus.rows
 */
export interface SshSystemStatusCpu {
  readonly total: number;
  readonly idle: number;
}

/** One `cpuN` line; `counters` is absent when the owner found it malformed. */
export interface SshSystemStatusCore {
  readonly name: string;
  readonly counters?: SshSystemStatusCpu;
}

export interface SshSystemStatusFilesystem {
  readonly filesystem: string;
  readonly mount: string;
  readonly totalBytes: number;
  readonly usedBytes: number;
  readonly freeBytes: number;
}

export interface SshSystemStatusInterface {
  readonly name: string;
  readonly receivedBytes: number;
  readonly transmittedBytes: number;
}

export interface SshSystemStatusProcess {
  readonly pid: number;
  readonly parentPid: number;
  readonly name: string;
  readonly residentBytes: number;
  readonly virtualBytes: number;
  readonly status: string;
  readonly elapsedSeconds: number;
  readonly cpuPercent?: number;
}

export interface SshSystemStatusTemperature {
  readonly name: string;
  readonly celsius: number;
}

const MAX_NAME_BYTES = 64;
const MAX_LABEL_BYTES = 256;
const MAX_PATH_BYTES = 1024;
const MAX_STATUS_BYTES = 16;
const MAX_U32 = 0xffff_ffff;

/** Owner text within `limit` UTF-8 bytes, and nonempty when required. */
export function systemStatusText(value: string, limit: number, nonEmpty = false): string {
  return Buffer.byteLength(value) > limit || (nonEmpty && value === "") ? invalid() : value;
}

type Visitors = Record<number, (wire: number, reader: WireReader) => void>;

/** Decode one nested row; an unknown or repeated field is a protocol error. */
function readRow(bytes: Uint8Array, visitors: Visitors): void {
  const seen = new Set<number>();
  decodeMessage(bytes, (field, wire, reader) => {
    const visit = visitors[field];
    if (!visit || seen.has(field)) return invalid();
    seen.add(field);
    visit(wire, reader);
  });
}

export function readSystemStatusCpu(bytes: Uint8Array): SshSystemStatusCpu {
  let total = 0;
  let idle = 0;
  readRow(bytes, {
    1: (wire, reader) => {
      total = uintValue(wire, reader);
    },
    2: (wire, reader) => {
      idle = uintValue(wire, reader);
    },
  });
  return idle <= total ? { total, idle } : invalid();
}

export function readSystemStatusCore(bytes: Uint8Array): SshSystemStatusCore {
  let name = "";
  let counters: SshSystemStatusCpu | undefined;
  readRow(bytes, {
    1: (wire, reader) => {
      name = stringValue(wire, reader);
    },
    2: (wire, reader) => {
      counters = readSystemStatusCpu(bytesValue(wire, reader));
    },
  });
  systemStatusText(name, MAX_NAME_BYTES, true);
  return counters ? { name, counters } : { name };
}

export function readSystemStatusFilesystem(bytes: Uint8Array): SshSystemStatusFilesystem {
  const row = { filesystem: "", mount: "", totalBytes: 0, usedBytes: 0, freeBytes: 0 };
  readRow(bytes, {
    1: (wire, reader) => {
      row.filesystem = stringValue(wire, reader);
    },
    2: (wire, reader) => {
      row.mount = stringValue(wire, reader);
    },
    3: (wire, reader) => {
      row.totalBytes = uintValue(wire, reader);
    },
    4: (wire, reader) => {
      row.usedBytes = uintValue(wire, reader);
    },
    5: (wire, reader) => {
      row.freeBytes = uintValue(wire, reader);
    },
  });
  systemStatusText(row.filesystem, MAX_PATH_BYTES, true);
  systemStatusText(row.mount, MAX_PATH_BYTES, true);
  return row;
}

export function readSystemStatusInterface(bytes: Uint8Array): SshSystemStatusInterface {
  const row = { name: "", receivedBytes: 0, transmittedBytes: 0 };
  readRow(bytes, {
    1: (wire, reader) => {
      row.name = systemStatusText(stringValue(wire, reader), MAX_NAME_BYTES);
    },
    2: (wire, reader) => {
      row.receivedBytes = uintValue(wire, reader);
    },
    3: (wire, reader) => {
      row.transmittedBytes = uintValue(wire, reader);
    },
  });
  return row;
}

export function readSystemStatusProcess(bytes: Uint8Array): SshSystemStatusProcess {
  const row = {
    pid: 0,
    parentPid: 0,
    name: "",
    residentBytes: 0,
    virtualBytes: 0,
    status: "",
    elapsedSeconds: 0,
  };
  let cpuPercent: number | undefined;
  readRow(bytes, {
    1: (wire, reader) => {
      row.pid = uintValue(wire, reader);
    },
    2: (wire, reader) => {
      row.parentPid = uintValue(wire, reader);
    },
    3: (wire, reader) => {
      row.name = stringValue(wire, reader);
    },
    4: (wire, reader) => {
      row.residentBytes = uintValue(wire, reader);
    },
    5: (wire, reader) => {
      row.virtualBytes = uintValue(wire, reader);
    },
    6: (wire, reader) => {
      row.status = stringValue(wire, reader);
    },
    7: (wire, reader) => {
      row.elapsedSeconds = uintValue(wire, reader);
    },
    8: (wire, reader) => {
      cpuPercent = uintValue(wire, reader) / 100;
    },
  });
  if (row.pid > MAX_U32 || row.parentPid > MAX_U32) return invalid();
  systemStatusText(row.name, MAX_LABEL_BYTES, true);
  systemStatusText(row.status, MAX_STATUS_BYTES, true);
  return cpuPercent === undefined ? row : { ...row, cpuPercent };
}

export function readSystemStatusTemperature(bytes: Uint8Array): SshSystemStatusTemperature {
  let name = "";
  let millidegrees = 0;
  readRow(bytes, {
    1: (wire, reader) => {
      name = stringValue(wire, reader);
    },
    2: (wire, reader) => {
      requireWireType(wire, 0);
      millidegrees = Number(reader.int64());
    },
  });
  if (millidegrees <= -100_000 || millidegrees >= 200_000) return invalid();
  return { name: systemStatusText(name, MAX_PATH_BYTES, true), celsius: millidegrees / 1000 };
}
