/**
 * Private desktop-to-backend recovery records for a Cua Driver release whose daemon retires on
 * loss (see `cuaDriverRetiresOnLoss`). Carried only over an inherited duplex pipe the desktop
 * opens for one backend launch: never env, argv, RPC, renderer input or logs.
 *
 * Desktop → server: `retired`, `ready`, `activate`. Server → desktop: `ack`. Each record names
 * the per-launch random `launch` id and the desktop-owned, monotonically increasing
 * `incarnation`. `ready` carries only the validated private endpoint, runtime generation and
 * release profile version; binary, state root and host identity stay fixed for the launch.
 */

export const CUA_RECOVERY_PROTOCOL_VERSION = 1;
/** One NDJSON record, newline excluded. Anything longer fails the channel closed. */
export const CUA_RECOVERY_MAX_LINE_BYTES = 4 * 1024;

const LAUNCH_PATTERN = /^[0-9a-f]{32}$/;
const GENERATION_PATTERN = /^[1-9][0-9]{0,15}$/;
const PROFILE_PATTERN = /^[0-9]+\.[0-9]+\.[0-9]+$/;
const MAX_ENDPOINT_BYTES = 512;
const WINDOWS_PIPE_PATTERN = /^\\\\\.\\pipe\\bigbud-cua-[0-9a-f-]{36}$/;
const UNIX_RUN_DIR_SUFFIX = /^[A-Za-z0-9]{6}$/;

interface RecordBase {
  readonly v: typeof CUA_RECOVERY_PROTOCOL_VERSION;
  readonly launch: string;
  readonly incarnation: number;
}

export interface CuaRecoveryRetired extends RecordBase {
  readonly type: "retired";
}
export interface CuaRecoveryReady extends RecordBase {
  readonly type: "ready";
  readonly endpoint: string;
  readonly generation: string;
  readonly profile: string;
}
export interface CuaRecoveryActivate extends RecordBase {
  readonly type: "activate";
}
export interface CuaRecoveryAck extends RecordBase {
  readonly type: "ack";
}

export type CuaRecoveryDesktopRecord = CuaRecoveryRetired | CuaRecoveryReady | CuaRecoveryActivate;
export type CuaRecoveryRecord = CuaRecoveryDesktopRecord | CuaRecoveryAck;

const KEYS: Readonly<Record<CuaRecoveryRecord["type"], ReadonlyArray<string>>> = {
  retired: ["v", "type", "launch", "incarnation"],
  activate: ["v", "type", "launch", "incarnation"],
  ack: ["v", "type", "launch", "incarnation"],
  ready: ["v", "type", "launch", "incarnation", "endpoint", "generation", "profile"],
};

function hasExactKeys(value: Record<string, unknown>, keys: ReadonlyArray<string>): boolean {
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function isEndpointShape(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    Buffer.byteLength(value) <= MAX_ENDPOINT_BYTES &&
    !/\p{Cc}/u.test(value)
  );
}

/** Strict decode of one line; `null` for anything that is not exactly one known record. */
export function parseCuaRecoveryRecord(line: string): CuaRecoveryRecord | null {
  if (Buffer.byteLength(line) > CUA_RECOVERY_MAX_LINE_BYTES) return null;
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const type = record.type;
  if (type !== "retired" && type !== "ready" && type !== "activate" && type !== "ack") return null;
  if (!hasExactKeys(record, KEYS[type])) return null;
  if (record.v !== CUA_RECOVERY_PROTOCOL_VERSION) return null;
  if (typeof record.launch !== "string" || !LAUNCH_PATTERN.test(record.launch)) return null;
  const incarnation = record.incarnation;
  if (typeof incarnation !== "number" || !Number.isSafeInteger(incarnation) || incarnation < 1)
    return null;
  if (type !== "ready") return record as unknown as CuaRecoveryRecord;
  if (
    !isEndpointShape(record.endpoint) ||
    typeof record.generation !== "string" ||
    !GENERATION_PATTERN.test(record.generation) ||
    typeof record.profile !== "string" ||
    !PROFILE_PATTERN.test(record.profile)
  )
    return null;
  return record as unknown as CuaRecoveryReady;
}

/** One newline-terminated record; throws rather than emit an oversized or invalid line. */
export function encodeCuaRecoveryRecord(record: CuaRecoveryRecord): string {
  const body = JSON.stringify(
    record.type === "ready"
      ? {
          v: record.v,
          type: record.type,
          launch: record.launch,
          incarnation: record.incarnation,
          endpoint: record.endpoint,
          generation: record.generation,
          profile: record.profile,
        }
      : { v: record.v, type: record.type, launch: record.launch, incarnation: record.incarnation },
  );
  if (parseCuaRecoveryRecord(body) === null) {
    throw new Error("Cua recovery record is invalid or too large.");
  }
  return `${body}\n`;
}

/**
 * Bounded NDJSON framing. `onRecord` gets each valid record; the first malformed or oversized
 * line calls `onFailure` once and stops all further delivery (fail closed). Contents are never
 * passed to `onFailure`, so callers cannot log them.
 */
export function createCuaRecoveryLineReader(
  onRecord: (record: CuaRecoveryRecord) => void,
  onFailure: () => void,
): (chunk: Buffer | string) => void {
  let carry = "";
  let failed = false;
  const fail = () => {
    if (failed) return;
    failed = true;
    carry = "";
    onFailure();
  };
  return (chunk) => {
    if (failed) return;
    carry += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    let end = carry.indexOf("\n");
    while (end >= 0) {
      const line = carry.slice(0, end);
      carry = carry.slice(end + 1);
      const record = parseCuaRecoveryRecord(line);
      if (!record) return fail();
      onRecord(record);
      if (failed) return;
      end = carry.indexOf("\n");
    }
    if (Buffer.byteLength(carry) > CUA_RECOVERY_MAX_LINE_BYTES) fail();
  };
}

function splitPath(path: string): { parent: string; name: string } {
  const index = path.lastIndexOf("/");
  return { parent: path.slice(0, Math.max(0, index)), name: path.slice(index + 1) };
}

/**
 * Whether `candidate` is a fresh private endpoint of the same form and scope as the launch
 * endpoint: on Unix `<per-user root>/cua-<scope tag>-<random>/cua.sock` in the same root and
 * scope; on Windows a `bigbud-cua-<uuid>` named pipe. The launch endpoint itself never qualifies,
 * so a replacement can never rebind a retired address.
 */
export function isCuaRecoveryEndpointAllowed(
  candidate: string,
  launchEndpoint: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (!isEndpointShape(candidate) || candidate === launchEndpoint) return false;
  if (platform === "win32") {
    return WINDOWS_PIPE_PATTERN.test(candidate) && WINDOWS_PIPE_PATTERN.test(launchEndpoint);
  }
  if (!candidate.startsWith("/") || candidate.includes("/../") || candidate.includes("/./"))
    return false;
  const next = splitPath(candidate);
  const launch = splitPath(launchEndpoint);
  if (next.name !== "cua.sock" || launch.name !== "cua.sock") return false;
  const nextDir = splitPath(next.parent);
  const launchDir = splitPath(launch.parent);
  if (!nextDir.parent || nextDir.parent !== launchDir.parent) return false;
  const scopePrefix = launchDir.name.slice(0, launchDir.name.lastIndexOf("-") + 1);
  if (!/^cua-[0-9a-f]{12}-$/.test(scopePrefix) || !nextDir.name.startsWith(scopePrefix))
    return false;
  return UNIX_RUN_DIR_SUFFIX.test(nextDir.name.slice(scopePrefix.length));
}
