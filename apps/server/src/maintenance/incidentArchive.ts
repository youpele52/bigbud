import { createHash } from "node:crypto";
import {
  createMaintenanceEvidenceRecord,
  EVIDENCE_LIFETIME_MS,
  maintenanceEvidenceStore,
  type MaintenanceEvidenceBridge,
} from "./evidence.ts";
import type { MaintenanceNotice } from "@bigbud/contracts/server/maintenance.ts";

const ownerId = "local-profile";
const SAFE_CODE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,79}$/;
const SAFE_DIGEST = /^[a-f0-9]{8,128}$/;
const SAFE_VERSION = /^[a-zA-Z0-9.+_-]{1,128}$/;
export function incidentArchive(bridge: MaintenanceEvidenceBridge, now = Date.now) {
  const vault = maintenanceEvidenceStore(bridge, now);
  const save = async (notice: MaintenanceNotice, facts: Record<string, unknown>) => {
    const record = createMaintenanceEvidenceRecord({
      incidentId: notice.id,
      ownerId,
      capturedAt: notice.timestamp,
      evidence: {
        operationId: notice.id,
        trigger: notice.installationId,
        phase: facts.phase,
        phases: [facts.phase],
        managerProof: facts.owner,
        recoveryOptions: [],
        output: typeof facts.output === "string" ? facts.output : undefined,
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
    const clean = JSON.parse(record.json) as {
      evidence?: Record<string, unknown>;
    };
    const evidence = clean.evidence ?? {};
    const manifest = {
      digest: vault.digest(record),
      ...(typeof evidence.intendedDigest === "string" && SAFE_DIGEST.test(evidence.intendedDigest)
        ? { candidateDigest: evidence.intendedDigest }
        : {}),
      ...(typeof evidence.intendedVersion === "string" &&
      SAFE_VERSION.test(evidence.intendedVersion)
        ? { version: evidence.intendedVersion }
        : {}),
      ...(typeof evidence.managerProof === "string" && SAFE_CODE.test(evidence.managerProof)
        ? { owner: evidence.managerProof }
        : {}),
      ...(typeof evidence.phase === "string" && SAFE_CODE.test(evidence.phase)
        ? { phase: evidence.phase }
        : {}),
    };
    return JSON.stringify(manifest);
  };
  async function read(id: string, manifest: string, claim: string, created: number) {
    if (
      typeof manifest !== "string" ||
      Buffer.byteLength(manifest, "utf8") > 2048 ||
      !/^[a-f0-9]{64}$/.test(claim) ||
      !Number.isSafeInteger(created) ||
      created > now() ||
      created + EVIDENCE_LIFETIME_MS <= now() ||
      createHash("sha256").update(manifest).digest("hex") !== claim
    )
      throw new Error("Changed incident binding");
    let ref: unknown;
    try {
      ref = JSON.parse(manifest);
    } catch {
      throw new Error("Changed incident binding");
    }
    if (
      typeof ref !== "object" ||
      ref === null ||
      !("digest" in ref) ||
      typeof ref.digest !== "string" ||
      !/^[a-f0-9]{64}$/.test(ref.digest)
    )
      throw new Error("Changed incident binding");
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
