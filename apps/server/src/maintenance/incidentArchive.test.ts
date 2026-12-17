import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import type { MaintenanceEvidenceRecord } from "@bigbud/contracts/server/maintenance.transport.ts";
import { incidentArchive } from "./incidentArchive.ts";

it("binds private evidence to its claim without storing diagnostic details in SQLite", async () => {
  let record: MaintenanceEvidenceRecord | undefined;
  const archive = incidentArchive({
    request: async (command) => {
      if (command.type === "put") record = command.record;
      return { ok: true, record: record ?? null };
    },
  });
  const timestamp = Date.now();
  const manifest = await archive.save(
    {
      id: "incident",
      installationId: "desktop",
      title: "Update failed",
      description: "Retry",
      timestamp,
      type: "error",
    },
    {
      phase: "failed",
      owner: "npm_token=private-value /Users/alice",
      version: "2.0.0",
      intendedDigest: "a".repeat(64),
      code: "ENOSPC",
      rawLog: "credential",
    },
  );
  expect(manifest).not.toContain("ENOSPC");
  expect(manifest).not.toContain("private-value");
  expect(manifest).not.toContain("/Users/alice");
  expect(JSON.parse(manifest!).owner).toBe("unknown");
  expect(JSON.parse(manifest!).candidateDigest).toBe("a".repeat(64));
  expect(JSON.parse(manifest!).phase).toBe("failed");
  const claim = createHash("sha256").update(manifest!).digest("hex");
  const read = () => archive.read("incident", manifest!, claim, timestamp);
  const saved = await read();
  expect(saved.json).toContain("ENOSPC");
  expect(saved.json).not.toContain("credential");
  await expect(archive.read("incident", manifest!, "changed", timestamp)).rejects.toThrow();
  await expect(archive.read("incident", "not-json", claim, timestamp)).rejects.toThrow();
  const expiredArchive = incidentArchive(
    { request: async () => ({ ok: true as const, record: saved }) },
    () => timestamp + 30 * 24 * 60 * 60 * 1000,
  );
  await expect(expiredArchive.read("incident", manifest!, claim, timestamp)).rejects.toThrow();
  record = { ...saved, json: "{}" };
  await expect(read()).rejects.toThrow();
  record = { ...saved, closedAt: timestamp };
  await expect(read()).rejects.toThrow();
  record = undefined;
  await expect(read()).rejects.toThrow();
});

it("stores only safe retry metadata in the manifest and keeps partial receipts private", async () => {
  let saved: MaintenanceEvidenceRecord | undefined;
  const archive = incidentArchive({
    request: async (command) => {
      if (command.type === "put") saved = command.record;
      return { ok: true, record: saved ?? null };
    },
  });
  const manifest = await archive.save(
    {
      id: "incident-receipt",
      installationId: "desktop",
      title: "Update failed",
      description: "Retry",
      timestamp: Date.now(),
      type: "error",
    },
    {
      phase: "failed",
      owner: "a".repeat(64),
      version: "1.2.3-beta+7",
      partialReceipt: "copilot-partial-123e4567-e89b-12d3-a456-426614174000",
    },
  );
  const decoded = JSON.parse(saved!.json) as {
    evidence: { phase: string; recoveryOptions: string[] };
  };
  expect(decoded.evidence.phase).toBe("failed");
  expect(decoded.evidence.recoveryOptions).toEqual([
    "copilot-partial-123e4567-e89b-12d3-a456-426614174000",
  ]);
  expect(JSON.parse(manifest!).owner).toBe("a".repeat(64));
  expect(JSON.parse(manifest!).version).toBe("1.2.3-beta+7");
  expect(manifest).not.toContain("copilot-partial-");
});
