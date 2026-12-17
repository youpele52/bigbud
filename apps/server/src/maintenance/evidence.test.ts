import { describe, expect, it } from "vitest";
import {
  createMaintenanceEvidenceRpc,
  createMaintenanceEvidenceRecord,
  formatMaintenanceEvidencePage,
  maintenanceEvidenceStore,
  sanitizeMaintenanceEvidence,
} from "./evidence.ts";

const record = createMaintenanceEvidenceRecord({
  incidentId: "incident-1",
  ownerId: "profile-1",
  capturedAt: 1_000,
  evidence: {
    hostAlias: "raw-hostname",
    stdout:
      "token=secret-value at /Users/person/private.txt https://example.invalid/signed?token=x",
    intendedVersion: "1.2.3",
    environment: { API_KEY: "secret" },
    unrelated: "discard me",
  },
});

describe("maintenance incident evidence", () => {
  it("redacts secrets, URLs, paths, identities, and unknown fields before serialization", () => {
    const decoded = JSON.parse(record.json);
    expect(decoded.evidence.hostAlias).toBe("[redacted]");
    expect(decoded.evidence.stdout).toEqual([]);
    expect(decoded.omissions).toContain("logs.summarized");
    expect(decoded.evidence).not.toHaveProperty("environment");
    expect(decoded.evidence).not.toHaveProperty("unrelated");
    expect(decoded.omissions).toContain("field.omitted");
  });

  it("redacts credential variants, home paths, email identities, and nested hostile text", () => {
    const result = sanitizeMaintenanceEvidence({
      stdout: "Authorization: Bearer bearer-secret /Users/alice/private.txt",
      stderr: "api_key=api-secret C:\\Users\\alice\\secrets.txt ~/.ssh/id_rsa",
      phases: [{ phase: "failed", expected: "contact alice@example.invalid token=other-secret" }],
      hostAlias: "host-12345678",
    });
    expect(result.json).not.toContain("bearer-secret");
    expect(result.json).not.toContain("api-secret");
    expect(result.json).not.toContain("alice@example.invalid");
    expect(result.json).not.toContain("/Users/alice");
    expect(result.json).not.toContain("C:\\\\Users");
    expect(result.json).not.toContain("id_rsa");
    expect(result.json).not.toContain("other-secret");
    expect(JSON.parse(result.json).evidence.hostAlias).toBe("host-12345678");
  });

  it("marks oversized fields and returns valid bounded JSON pages", async () => {
    const oversized = createMaintenanceEvidenceRecord({
      incidentId: "incident-2",
      ownerId: "profile-1",
      capturedAt: 1_000,
      evidence: Object.fromEntries(
        [
          "operationId",
          "attemptId",
          "trigger",
          "managerProof",
          "intendedVersion",
          "observedVersion",
          "intendedDigest",
          "observedDigest",
          "channel",
          "action",
          "platform",
          "compatibility",
          "activeWork",
          "signal",
          "verification",
          "cleanup",
          "recoveryOptions",
          "phase",
          "state",
          "causes",
        ].map((key) => [
          key,
          Array.from({ length: 128 }, () =>
            key.endsWith("Digest") ? "a".repeat(64) : "x".repeat(80),
          ),
        ]),
      ),
    });
    const bridge = {
      request: async () => ({ ok: true as const, record: oversized }),
    };
    const store = maintenanceEvidenceStore(bridge, () => 1_001);
    const first = await store.page("profile-1", "incident-2");
    expect(Buffer.byteLength(first.json)).toBeLessThanOrEqual(16 * 1024);
    expect(JSON.parse(first.json)).toHaveProperty("chunk");
    expect(first.nextCursor).toBeDefined();
    const second = await store.page("profile-1", "incident-2", first.nextCursor);
    expect(JSON.parse(second.json).offset).toBe(Number(first.nextCursor));
    const small = formatMaintenanceEvidencePage(oversized, undefined, 512);
    expect(Buffer.byteLength(small.json)).toBeLessThanOrEqual(512);
    expect(small.nextCursor).toBeDefined();
    expect(Number(small.nextCursor)).toBeGreaterThan(0);
  });

  it("rejects cursors inside UTF-8 characters and emits complete bounded pages", () => {
    const pagedRecord = {
      ...createMaintenanceEvidenceRecord({
        incidentId: "incident-unicode",
        ownerId: "profile-1",
        capturedAt: 1_000,
        evidence: { phase: "failed" },
      }),
      json: JSON.stringify({ evidence: { diagnostic: "🚀".repeat(800) }, omissions: [] }),
    };
    const bytes = Buffer.from(pagedRecord.json, "utf8");
    const emojiOffset = bytes.indexOf(Buffer.from("🚀"));
    expect(formatMaintenanceEvidencePage(pagedRecord, String(emojiOffset + 1)).expired).toBe(true);
    expect(formatMaintenanceEvidencePage(pagedRecord, "9999999999").expired).toBe(true);
    let cursor: string | undefined;
    let combined = "";
    do {
      const page = formatMaintenanceEvidencePage(pagedRecord, cursor, 512);
      expect(Buffer.byteLength(page.json)).toBeLessThanOrEqual(512);
      const parsed = JSON.parse(page.json) as { chunk: string };
      combined += parsed.chunk;
      cursor = page.nextCursor;
    } while (cursor);
    expect(combined).toBe(pagedRecord.json);
  });

  it("rejects expired evidence and returns no record for another owner", async () => {
    const bridge = { request: async () => ({ ok: true as const, record }) };
    const store = maintenanceEvidenceStore(
      bridge,
      () => record.capturedAt + 30 * 24 * 60 * 60 * 1000,
    );
    expect(await store.get(record.ownerId, record.incidentId)).toBeNull();
    expect(await store.page("other-profile", record.incidentId)).toMatchObject({ expired: true });
  });

  it("correlates private desktop bridge replies and times out without retrying", async () => {
    let emitted: unknown;
    const rpc = createMaintenanceEvidenceRpc((message) => {
      emitted = message;
      return true;
    }, 100);
    const request = rpc.request({ type: "get", ownerId: "profile-1", incidentId: "incident-1" });
    const message = emitted as { type: string; id: string };
    expect(
      rpc.receive({
        type: "maintenance.evidence.response",
        id: "wrong",
        result: { ok: true, record: null },
      }),
    ).toBe(false);
    expect(
      rpc.receive({
        type: "maintenance.evidence.response",
        id: message.id,
        result: { ok: true, record: null },
      }),
    ).toBe(true);
    await expect(request).resolves.toEqual({ ok: true, record: null });
    await expect(rpc.request({ type: "purge" })).resolves.toEqual({
      ok: false,
      code: "unavailable",
    });
  });

  it("bounds and records omission markers", () => {
    const result = sanitizeMaintenanceEvidence({ stderr: "safe".repeat(4000), secret: "discard" });
    expect(Buffer.byteLength(result.json)).toBeLessThanOrEqual(1024 * 1024);
    expect(result.omissions).toContain("field.omitted");
  });
});
