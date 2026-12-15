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
    { phase: "failed", owner: "digest", version: "2.0.0", code: "ENOSPC", rawLog: "credential" },
  );
  expect(manifest).not.toContain("ENOSPC");
  const claim = createHash("sha256").update(manifest!).digest("hex");
  const read = () => archive.read("incident", manifest!, claim, timestamp);
  const saved = await read();
  expect(saved.json).toContain("ENOSPC");
  expect(saved.json).not.toContain("credential");
  await expect(archive.read("incident", manifest!, "changed", timestamp)).rejects.toThrow();
  record = { ...saved, json: "{}" };
  await expect(read()).rejects.toThrow();
  record = { ...saved, closedAt: timestamp };
  await expect(read()).rejects.toThrow();
  record = undefined;
  await expect(read()).rejects.toThrow();
});
