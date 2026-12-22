export const EVIDENCE_INCIDENT_LIMIT = 1024 * 1024;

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
  "output",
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
  "signal",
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
const SAFE_NESTED_FIELDS = new Set([
  ...ALLOWED_FIELDS,
  "timestamp",
  "startedAt",
  "endedAt",
  "durationMs",
  "revision",
  "expected",
  "actual",
  "safeFactCodes",
  "digest",
  "version",
  "attempt",
  "statusCode",
  "verified",
  "count",
]);
const SAFE_CODE_VALUE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,79}$/;
/** Everything invisible except tabs and line breaks. */
const OUTPUT_CONTROL = /[^\P{Cc}\n\t]|[\p{Cf}\u2028\u2029]/gu;
const OUTPUT_LIMIT = 16 * 1024;
const SAFE_ID = /^[a-zA-Z0-9._:-]{1,256}$/;
const CONTROL = /[\p{Cc}\p{Cf}\u2028\u2029]/gu;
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
      // The native worker already shortened installer output and removed private values from it.
      if (key === "output" && depth === 1) {
        const output = value.normalize("NFC").replace(OUTPUT_CONTROL, "");
        if (output.length > OUTPUT_LIMIT) omissions.add("output.truncated");
        return output.slice(-OUTPUT_LIMIT);
      }
      const text = value.normalize("NFC").replace(CONTROL, "");
      if (key === "stdout" || key === "stderr") {
        omissions.add("logs.summarized");
        return [...new Set(text.match(LOG_CODE) ?? [])].slice(0, 32);
      }
      if (CODE_FIELDS.has(key) || key === "safeFactCodes") {
        if (!SAFE_CODE_VALUE.test(text)) {
          omissions.add("fact.invalid");
          return "unknown";
        }
        return text;
      }
      if (key === "operationId" || key === "attemptId") {
        if (!SAFE_ID.test(text)) {
          omissions.add("identity.invalid");
          return undefined;
        }
        return text;
      }
      if (key === "intendedDigest" || key === "observedDigest" || key === "digest") {
        if (!/^[a-f0-9]{8,128}$/i.test(text)) {
          omissions.add("digest.invalid");
          return undefined;
        }
        return text.toLowerCase();
      }
      if (key === "intendedVersion" || key === "observedVersion" || key === "version") {
        if (!/^[a-zA-Z0-9.+_-]{1,128}$/.test(text)) {
          omissions.add("version.invalid");
          return undefined;
        }
        return text;
      }
      if (key === "hostAlias") {
        if (/^host-[a-f0-9]{8}$/i.test(text)) return text.toLowerCase();
        omissions.add("identity.redacted");
        return "[redacted]";
      }
      if ((key === "expected" || key === "actual") && SAFE_CODE_VALUE.test(text)) return text;
      omissions.add(
        /hostname|computer|user(name)?|email|address|account|host/i.test(key)
          ? "identity.redacted"
          : "text.redacted",
      );
      return "[redacted]";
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
          /credential|environment|contents|prompt|conversation|rawLog|privateKey|signedUrl|token|secret|password/i.test(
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
  const evidence = cleaned && typeof cleaned === "object" ? cleaned : {};
  const value = { evidence, omissions: [...omissions].toSorted() };
  let json = JSON.stringify(value);
  if (Buffer.byteLength(json, "utf8") > EVIDENCE_INCIDENT_LIMIT) {
    const data = evidence as Record<string, unknown>;
    for (const field of [
      "output",
      "stdout",
      "stderr",
      "priorAttempts",
      "phases",
      "causes",
      "verification",
    ]) {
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
