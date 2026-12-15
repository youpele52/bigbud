import { createHash } from "node:crypto";
import {
  createMaintenanceEvidenceRecord,
  maintenanceEvidenceStore,
  type MaintenanceEvidenceBridge,
} from "./evidence.ts";
import type { MaintenanceNotice } from "@bigbud/contracts/server/maintenance.ts";

const ownerId = "local-profile";
export function incidentArchive(bridge: MaintenanceEvidenceBridge) {
  const vault = maintenanceEvidenceStore(bridge);
  const save = async (notice: MaintenanceNotice, facts: Record<string, unknown>) => {
    const record = createMaintenanceEvidenceRecord({
      incidentId: notice.id,
      ownerId,
      capturedAt: notice.timestamp,
      evidence: {
        operationId: notice.id,
        trigger: notice.installationId,
        phases: [facts.phase],
        managerProof: facts.owner,
        intendedVersion: facts.version,
        intendedDigest: facts.intendedDigest,
        observedVersion: facts.installed,
        channel: facts.channel,
        platform: facts.platform,
        causes: facts.code ? [facts.code] : [],
        priorAttempts: facts.attempt,
        action: facts.installer,
        compatibility: facts.arch,
        times: [notice.timestamp],
        verification: facts.revision,
      },
    });
    if (!(await vault.put(record))) return null;
    return JSON.stringify({
      digest: vault.digest(record),
      candidateDigest: facts.intendedDigest,
      version: facts.version,
      owner: facts.owner,
      phase: facts.phase,
    });
  };
  async function read(id: string, manifest: string, claim: string, created: number) {
    if (createHash("sha256").update(manifest).digest("hex") !== claim)
      throw new Error("Changed incident binding");
    const ref = JSON.parse(manifest) as { digest?: string };
    const record = await vault.get(ownerId, id);
    if (
      !record ||
      record.closedAt !== null ||
      record.capturedAt !== created ||
      vault.digest(record) !== ref.digest
    )
      throw new Error("Incident evidence unavailable");
    return record;
  }
  return {
    save,
    read,
    close: (id: string) => vault.close(ownerId, id),
    purge: () => bridge.request({ type: "purge", ownerId }),
  };
}
