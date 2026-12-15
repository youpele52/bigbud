import { createHash, randomUUID } from "node:crypto";
import type {
  MaintenanceEvidenceCommand,
  MaintenanceEvidenceMessage,
  MaintenanceEvidenceRecord,
  MaintenanceEvidenceResult,
} from "@bigbud/contracts/server/maintenance.transport.ts";

export const EVIDENCE_INLINE_LIMIT = 16 * 1024;
export const EVIDENCE_INCIDENT_LIMIT = 1024 * 1024;
export const EVIDENCE_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;
const SAFE_ID = /^[a-zA-Z0-9._:-]{1,256}$/;
const ALLOWED_FIELDS = new Set([
  "hostAlias",
  "operationId",
  "attemptId",
  "trigger",
  "phases",
  "times",
  "managerProof",
  "intendedVersion",
  "observedVersion",
  "intendedDigest",
  "observedDigest",
  "channel",
  "action",
  "platform",
  "compatibility",
  "locks",
  "activeWork",
  "causes",
  "exitCode",
  "signal",
  "stdout",
  "stderr",
  "verification",
  "priorAttempts",
  "cleanup",
  "recoveryOptions",
  "phase",
  "state",
  "code",
  "name",
  "kind",
  "result",
  "status",
  "reason",
  "messageCode",
]);
const SECRET =
  /(?:bearer\s+|(?:api[_-]?key|token|password|secret|private[_-]?key)\s*[:=]\s*)[^\s,;]+/gi;
const URL = /\b(?:https?|ssh|file):\/\/[^\s"'<>]+/gi;
const ABSOLUTE_PATH = /(?:^|\s)(?:\/[^\s]+|[A-Z]:\\[^\s]+)/g;
const CONTROL = /\p{Cc}/gu;
const CODE_FIELDS = new Set([
  "trigger",
  "phases",
  "managerProof",
  "channel",
  "action",
  "platform",
  "compatibility",
  "locks",
  "activeWork",
  "causes",
  "verification",
  "cleanup",
  "recoveryOptions",
  "phase",
  "state",
  "code",
  "name",
  "kind",
  "result",
  "status",
  "reason",
  "messageCode",
]);
const SAFE_CODE_VALUE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,79}$/;
const SAFE_NESTED_FIELDS = new Set([
  ...ALLOWED_FIELDS,
  "phase",
  "state",
  "timestamp",
  "startedAt",
  "endedAt",
  "durationMs",
  "code",
  "name",
  "kind",
  "result",
  "revision",
  "status",
  "expected",
  "actual",
  "reason",
  "safeFactCodes",
  "digest",
  "version",
  "attempt",
  "statusCode",
  "verified",
  "count",
  "messageCode",
]);
const SAFE_ID_FIELDS = new Set(["operationId", "attemptId"]);
const LOG_CODE =
  /\b(?:EACCES|ENOSPC|EPERM|ETIMEDOUT|ECONNRESET|ENOTFOUND|EAI_AGAIN|ERR_[A-Z_]{1,60})\b/g;

export function sanitizeMaintenanceEvidence(input: unknown): {
  json: string;
  omissions: readonly string[];
} {
  const omissions = new Set<string>();
  let visited = 0;
  const sanitize = (value: unknown, key: string, depth: number): unknown => {
    visited++;
    if (visited > 2048) {
      omissions.add("item.limit");
      return undefined;
    }
    if (depth > 8) {
      omissions.add("depth.limit");
      return undefined;
    }
    if (typeof value === "string") {
      let text = value.normalize("NFC").replace(CONTROL, "");
      if ((key === "stdout" || key === "stderr") && depth === 1) {
        omissions.add("logs.summarized");
        return [...new Set(text.match(LOG_CODE) ?? [])].slice(0, 32);
      }
      if (CODE_FIELDS.has(key) || SAFE_ID_FIELDS.has(key)) {
        if (!SAFE_CODE_VALUE.test(text)) {
          omissions.add("fact.invalid");
          return "unknown";
        }
        return text;
      }
      if (key === "intendedDigest" || key === "observedDigest") {
        if (!/^[a-f0-9]{8,128}$/i.test(text)) {
          omissions.add("digest.invalid");
          return undefined;
        }
        return text;
      }
      if (key === "intendedVersion" || key === "observedVersion") {
        if (!/^[a-zA-Z0-9.+_-]{1,128}$/.test(text)) {
          omissions.add("version.invalid");
          return undefined;
        }
        return text;
      }
      text = text
        .replace(SECRET, "[redacted]")
        .replace(URL, "[redacted-url]")
        .replace(ABSOLUTE_PATH, " [redacted-path]");
      if (
        /hostname|computer|user(name)?|email|address/i.test(key) ||
        (key === "hostAlias" && !/^host-[a-f0-9]{8}$/i.test(text))
      ) {
        omissions.add("identity.redacted");
        return "[redacted]";
      }
      if (text.length > 8192) {
        text = text.slice(0, 8192);
        omissions.add("field.truncated");
      }
      return text;
    }
    if (
      value === null ||
      typeof value === "boolean" ||
      (typeof value === "number" && Number.isFinite(value))
    )
      return value;
    if (Array.isArray(value)) {
      if (value.length > 128) omissions.add("array.truncated");
      return value
        .slice(0, 128)
        .map((entry) => sanitize(entry, key, depth + 1))
        .filter((entry) => entry !== undefined);
    }
    if (typeof value === "object" && value !== null) {
      const output: Record<string, unknown> = {};
      for (const [field, entry] of Object.entries(value)) {
        if (
          (depth === 0 && !ALLOWED_FIELDS.has(field)) ||
          (depth > 0 && !SAFE_NESTED_FIELDS.has(field))
        ) {
          omissions.add("field.omitted");
          continue;
        }
        if (
          /credential|environment|contents|prompt|conversation|rawLog|privateKey|signedUrl/i.test(
            field,
          )
        ) {
          omissions.add("sensitive.field.omitted");
          continue;
        }
        const clean = sanitize(entry, field, depth + 1);
        if (clean !== undefined) output[field] = clean;
      }
      return output;
    }
    omissions.add("value.unsupported");
    return undefined;
  };
  const cleaned = sanitize(input, "", 0);
  const value = { evidence: cleaned, omissions: [...omissions].toSorted() };
  let json = JSON.stringify(value);
  if (Buffer.byteLength(json, "utf8") > EVIDENCE_INCIDENT_LIMIT) {
    const data = (value.evidence ?? {}) as Record<string, unknown>;
    for (const field of ["stdout", "stderr", "priorAttempts", "phases", "causes", "verification"]) {
      if (!(field in data)) continue;
      delete data[field];
      omissions.add("incident.limit");
      json = JSON.stringify({ evidence: data, omissions: [...omissions].toSorted() });
      if (Buffer.byteLength(json, "utf8") <= EVIDENCE_INCIDENT_LIMIT) break;
    }
  }
  if (Buffer.byteLength(json, "utf8") > EVIDENCE_INCIDENT_LIMIT)
    throw new Error("Sanitized incident evidence exceeds its storage limit.");
  return { json, omissions: [...omissions].toSorted() };
}

export function createMaintenanceEvidenceRecord(input: {
  readonly incidentId: string;
  readonly ownerId: string;
  readonly capturedAt: number;
  readonly evidence: unknown;
}): MaintenanceEvidenceRecord {
  if (
    !SAFE_ID.test(input.incidentId) ||
    !SAFE_ID.test(input.ownerId) ||
    !Number.isSafeInteger(input.capturedAt)
  )
    throw new Error("Maintenance evidence identity is invalid.");
  const { json } = sanitizeMaintenanceEvidence(input.evidence);
  return {
    incidentId: input.incidentId,
    ownerId: input.ownerId,
    capturedAt: input.capturedAt,
    closedAt: null,
    json,
  };
}

export interface MaintenanceEvidencePage {
  readonly json: string;
  readonly nextCursor?: string;
  readonly omissions: readonly string[];
  readonly expired: boolean;
}

export function formatMaintenanceEvidencePage(
  record: MaintenanceEvidenceRecord,
  cursor?: string,
  maxBytes = EVIDENCE_INLINE_LIMIT,
): MaintenanceEvidencePage {
  const offset = cursor === undefined ? 0 : /^\d{1,10}$/.test(cursor) ? Number(cursor) : -1;
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 512)
    return { json: "{}", omissions: ["page.limit.invalid"], expired: true };
  const limit = Math.min(EVIDENCE_INLINE_LIMIT, maxBytes);
  if (!Number.isSafeInteger(offset) || offset < 0)
    return { json: "{}", omissions: ["cursor.invalid"], expired: true };
  const bytes = Buffer.from(record.json, "utf8");
  if (offset > bytes.length) return { json: "{}", omissions: ["cursor.invalid"], expired: true };
  let omissions: string[] = [];
  try {
    const decoded: unknown = JSON.parse(record.json);
    if (
      typeof decoded === "object" &&
      decoded !== null &&
      "omissions" in decoded &&
      Array.isArray(decoded.omissions)
    )
      omissions = decoded.omissions
        .filter((item): item is string => typeof item === "string")
        .slice(0, 64);
  } catch {
    omissions = ["evidence.invalid"];
  }
  const start = offset;
  let end = Math.min(start + Math.max(1, limit - 128), bytes.length);
  let json = "";
  while (end >= start) {
    while (end > start && end < bytes.length && ((bytes[end] ?? 0) & 0xc0) === 0x80) end--;
    json = JSON.stringify({
      offset: start,
      totalBytes: bytes.length,
      chunk: bytes.subarray(start, end).toString("utf8"),
    });
    if (Buffer.byteLength(json, "utf8") <= limit) break;
    end -= Math.max(1, Math.ceil((Buffer.byteLength(json, "utf8") - limit) / 2));
  }
  return {
    json,
    ...(end < bytes.length ? { nextCursor: String(end) } : {}),
    omissions,
    expired: false,
  };
}

export interface MaintenanceEvidenceBridge {
  request(command: MaintenanceEvidenceCommand): Promise<MaintenanceEvidenceResult>;
}

export function createMaintenanceEvidenceRpc(
  send: (message: MaintenanceEvidenceMessage) => boolean,
  timeoutMs = 10_000,
) {
  const pending = new Map<string, (result: MaintenanceEvidenceResult) => void>();
  return {
    request(command: MaintenanceEvidenceCommand): Promise<MaintenanceEvidenceResult> {
      if (pending.size >= 16) return Promise.resolve({ ok: false, code: "unavailable" });
      const id = randomUUID();
      return new Promise((resolve) => {
        const timer = setTimeout(() => finish({ ok: false, code: "unavailable" }), timeoutMs);
        function finish(result: MaintenanceEvidenceResult) {
          clearTimeout(timer);
          pending.delete(id);
          resolve(result);
        }
        pending.set(id, finish);
        if (!send({ type: "maintenance.evidence.request", id, command }))
          finish({ ok: false, code: "unavailable" });
      });
    },
    receive(message: MaintenanceEvidenceMessage) {
      if (message?.type !== "maintenance.evidence.response" || typeof message.id !== "string")
        return false;
      const resolve = pending.get(message.id);
      if (!resolve) return false;
      const result = message.result;
      if (!result || typeof result !== "object" || typeof result.ok !== "boolean")
        resolve({ ok: false, code: "invalid" });
      else resolve(result);
      return true;
    },
    close() {
      for (const resolve of pending.values()) resolve({ ok: false, code: "unavailable" });
    },
  };
}

export function maintenanceEvidenceStore(bridge: MaintenanceEvidenceBridge, now = Date.now) {
  const put = async (record: MaintenanceEvidenceRecord) => {
    if (
      !SAFE_ID.test(record.ownerId) ||
      !SAFE_ID.test(record.incidentId) ||
      Buffer.byteLength(record.json, "utf8") > EVIDENCE_INCIDENT_LIMIT ||
      record.capturedAt + EVIDENCE_LIFETIME_MS <= now()
    )
      return false;
    return (await bridge.request({ type: "put", record })).ok;
  };
  const get = async (ownerId: string, incidentId: string) => {
    const result = await bridge.request({ type: "get", ownerId, incidentId });
    if (
      !result.ok ||
      !result.record ||
      result.record.ownerId !== ownerId ||
      result.record.incidentId !== incidentId ||
      result.record.capturedAt + EVIDENCE_LIFETIME_MS <= now()
    )
      return null;
    return result.record;
  };
  const close = async (ownerId: string, incidentId: string, closedAt = now()) =>
    (await bridge.request({ type: "close", ownerId, incidentId, closedAt })).ok;
  const page = async (
    ownerId: string,
    incidentId: string,
    cursor?: string,
    maxBytes = EVIDENCE_INLINE_LIMIT,
  ) => {
    const record = await get(ownerId, incidentId);
    return record
      ? formatMaintenanceEvidencePage(record, cursor, maxBytes)
      : { json: "{}", omissions: ["evidence.expired-or-unavailable"], expired: true };
  };
  const digest = (record: MaintenanceEvidenceRecord) =>
    createHash("sha256").update(record.json).digest("hex");
  return { put, get, close, page, digest };
}
