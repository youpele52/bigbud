import type { WireReader, WireWriter } from "../remote-agent/remoteAgentProtocol.codec.wire.ts";
import { decodeMessage } from "../remote-agent/remoteAgentProtocol.codec.wire.ts";
import {
  boolValue,
  bytesValue,
  EMPTY,
  invalid,
  stringValue,
  uintValue,
} from "./sshOwnerClient.codec.wire.ts";
import {
  readSystemStatusCore,
  readSystemStatusCpu,
  readSystemStatusFilesystem,
  readSystemStatusInterface,
  readSystemStatusProcess,
  readSystemStatusTemperature,
  systemStatusText,
  type SshSystemStatusCore,
  type SshSystemStatusCpu,
  type SshSystemStatusFilesystem,
  type SshSystemStatusInterface,
  type SshSystemStatusProcess,
  type SshSystemStatusTemperature,
} from "./sshOwnerClient.codec.systemStatus.rows.ts";

/**
 * W7 remote system stats: Request 180 `sample_system_status` has no operands;
 * Reply 101 carries the owner's typed, bounded parse of its fixed recipe. The
 * client never sends a command. Decoding fails closed: an unknown or repeated
 * scalar field, an over-limit list or string, or the reserved raw-text field 1
 * of an older owner is a protocol error.
 */
export type SystemStatusOperation = { readonly kind: "sampleSystemStatus" };

/** One complete owner sample. Only `osName` is set when the OS is not Linux. */
export interface SshSystemStatusSample {
  readonly osName: string;
  readonly hostname?: string;
  readonly architecture?: string;
  readonly kernel?: string;
  readonly cpu?: SshSystemStatusCpu;
  readonly cores: ReadonlyArray<SshSystemStatusCore>;
  readonly memoryTotalBytes?: number;
  readonly memoryAvailableBytes?: number;
  readonly swapTotalBytes?: number;
  readonly swapFreeBytes?: number;
  readonly uptimeSeconds?: number;
  readonly filesystems: ReadonlyArray<SshSystemStatusFilesystem>;
  readonly filesystemsTruncated: boolean;
  readonly interfaces: ReadonlyArray<SshSystemStatusInterface>;
  readonly interfacesTruncated: boolean;
  readonly processes: ReadonlyArray<SshSystemStatusProcess>;
  readonly processesTruncated: boolean;
  readonly temperatures: ReadonlyArray<SshSystemStatusTemperature>;
}

export type SystemStatusOutcome = {
  readonly kind: "systemStatusSample";
  readonly value: SshSystemStatusSample;
};

export const SYSTEM_STATUS_REPLY_FIELD = 101;
const MAX_LISTED = 64;
const MAX_PROCESSES = 1_000;
const MAX_LABEL_BYTES = 256;

export function isSystemStatusOperation<O extends { readonly kind: string }>(
  operation: O,
): operation is Extract<O, SystemStatusOperation> {
  return operation.kind === "sampleSystemStatus";
}

export function writeSystemStatusOperation(writer: WireWriter) {
  writer.fieldRepeatedMessage(180, EMPTY);
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

function push<T>(list: T[], limit: number, value: T): void {
  if (list.length >= limit) return invalid();
  list.push(value);
}

export function readSystemStatusOutcome(bytes: Uint8Array): SystemStatusOutcome {
  const cores: SshSystemStatusCore[] = [];
  const filesystems: SshSystemStatusFilesystem[] = [];
  const interfaces: SshSystemStatusInterface[] = [];
  const processes: SshSystemStatusProcess[] = [];
  const temperatures: SshSystemStatusTemperature[] = [];
  const sample: Mutable<SshSystemStatusSample> = {
    osName: "",
    cores,
    filesystems,
    filesystemsTruncated: false,
    interfaces,
    interfacesTruncated: false,
    processes,
    processesTruncated: false,
    temperatures,
  };
  const seen = new Set<number>();
  const label = (wire: number, reader: WireReader) =>
    systemStatusText(stringValue(wire, reader), MAX_LABEL_BYTES);
  const amount = (wire: number, reader: WireReader) => uintValue(wire, reader);
  decodeMessage(bytes, (field, wire, reader) => {
    const repeated = field === 7 || field === 13 || field === 15 || field === 17 || field === 19;
    if (!repeated && seen.has(field)) return invalid();
    seen.add(field);
    switch (field) {
      case 2:
        sample.osName = label(wire, reader);
        return;
      case 3:
        sample.hostname = label(wire, reader);
        return;
      case 4:
        sample.architecture = label(wire, reader);
        return;
      case 5:
        sample.kernel = label(wire, reader);
        return;
      case 6:
        sample.cpu = readSystemStatusCpu(bytesValue(wire, reader));
        return;
      case 7:
        push(cores, MAX_LISTED, readSystemStatusCore(bytesValue(wire, reader)));
        return;
      case 8:
        sample.memoryTotalBytes = amount(wire, reader);
        return;
      case 9:
        sample.memoryAvailableBytes = amount(wire, reader);
        return;
      case 10:
        sample.swapTotalBytes = amount(wire, reader);
        return;
      case 11:
        sample.swapFreeBytes = amount(wire, reader);
        return;
      case 12:
        sample.uptimeSeconds = amount(wire, reader) / 100;
        return;
      case 13:
        push(filesystems, MAX_LISTED, readSystemStatusFilesystem(bytesValue(wire, reader)));
        return;
      case 14:
        sample.filesystemsTruncated = boolValue(wire, reader);
        return;
      case 15:
        push(interfaces, MAX_LISTED, readSystemStatusInterface(bytesValue(wire, reader)));
        return;
      case 16:
        sample.interfacesTruncated = boolValue(wire, reader);
        return;
      case 17:
        push(processes, MAX_PROCESSES, readSystemStatusProcess(bytesValue(wire, reader)));
        return;
      case 18:
        sample.processesTruncated = boolValue(wire, reader);
        return;
      case 19:
        push(temperatures, MAX_LISTED, readSystemStatusTemperature(bytesValue(wire, reader)));
        return;
      default:
        return invalid();
    }
  });
  return { kind: "systemStatusSample", value: sample };
}
