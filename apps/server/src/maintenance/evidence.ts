import { createHash, randomUUID } from "node:crypto";
import type {
  MaintenanceEvidenceCommand,
  MaintenanceEvidenceMessage,
  MaintenanceEvidenceRecord,
  MaintenanceEvidenceResult,
} from "@bigbud/contracts/server/maintenance.transport.ts";
import { EVIDENCE_INCIDENT_LIMIT, sanitizeMaintenanceEvidence } from "./evidence.redaction.ts";

export const EVIDENCE_INLINE_LIMIT = 16 * 1024;
export { EVIDENCE_INCIDENT_LIMIT, sanitizeMaintenanceEvidence };
export const EVIDENCE_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;
const SAFE_ID = /^[a-zA-Z0-9._:-]{1,256}$/;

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
  if (
    typeof record.json !== "string" ||
    Buffer.byteLength(record.json, "utf8") > EVIDENCE_INCIDENT_LIMIT
  )
    return { json: "{}", omissions: ["evidence.invalid"], expired: true };
  const bytes = Buffer.from(record.json, "utf8");
  if (
    offset > bytes.length ||
    (offset > 0 && offset < bytes.length && ((bytes[offset] ?? 0) & 0xc0) === 0x80)
  )
    return { json: "{}", omissions: ["cursor.invalid"], expired: true };
  let omissions: string[] = [];
  try {
    const decoded: unknown = JSON.parse(record.json);
    if (
      typeof decoded !== "object" ||
      decoded === null ||
      !("evidence" in decoded) ||
      !("omissions" in decoded) ||
      !Array.isArray(decoded.omissions)
    )
      throw new Error("Malformed evidence JSON");
    omissions = decoded.omissions
      .filter(
        (item): item is string => typeof item === "string" && /^[a-zA-Z0-9._:-]{1,80}$/.test(item),
      )
      .slice(0, 64);
  } catch {
    return { json: "{}", omissions: ["evidence.invalid"], expired: true };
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
      !Number.isSafeInteger(record.capturedAt) ||
      record.capturedAt > now() ||
      record.closedAt !== null ||
      typeof record.json !== "string" ||
      Buffer.byteLength(record.json, "utf8") > EVIDENCE_INCIDENT_LIMIT ||
      record.capturedAt + EVIDENCE_LIFETIME_MS <= now()
    )
      return false;
    return (await bridge.request({ type: "put", record })).ok;
  };
  const get = async (ownerId: string, incidentId: string) => {
    const result = await bridge.request({ type: "get", ownerId, incidentId });
    const record = result.ok ? result.record : null;
    if (
      !record ||
      record.ownerId !== ownerId ||
      record.incidentId !== incidentId ||
      !Number.isSafeInteger(record.capturedAt) ||
      record.capturedAt > now() ||
      (record.closedAt !== null && !Number.isSafeInteger(record.closedAt)) ||
      typeof record.json !== "string" ||
      Buffer.byteLength(record.json, "utf8") > EVIDENCE_INCIDENT_LIMIT ||
      record.capturedAt + EVIDENCE_LIFETIME_MS <= now()
    )
      return null;
    return record;
  };
  const close = async (ownerId: string, incidentId: string, closedAt = now()) => {
    if (
      !SAFE_ID.test(ownerId) ||
      !SAFE_ID.test(incidentId) ||
      !Number.isSafeInteger(closedAt) ||
      closedAt > now()
    )
      return false;
    return (await bridge.request({ type: "close", ownerId, incidentId, closedAt })).ok;
  };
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
