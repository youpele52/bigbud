import { quarantineCopilotOwnedPartial } from "./partialCopilot.ts";
import { formatMaintenanceEvidencePage } from "./evidence.ts";
import { evidenceCursor } from "./repair/Repair.validation.ts";
import { activeVersionVerified } from "./health.ts";
import { fingerprint } from "./inventory.ts";
import * as Effect from "effect/Effect";
import type { Owner } from "./owner.ts";
import type {
  MaintenanceRepairCallbacks,
  MaintenanceRepairProbe,
  MaintenanceRepairVerification,
} from "./repair/Repair.types.ts";
import { getSelected, perform, resourcesAllow } from "./operations.ts";

interface Evidence {
  candidateDigest?: string;
  owner?: string;
  version?: string;
  phase?: string;
  revision?: number;
}
interface RecordRow {
  evidence: string;
  created: number;
  digest: string;
  installation: string;
  revision: number;
  deadline: string;
}
const safe = <A>(op: () => Promise<A>) =>
  Effect.tryPromise({ try: op, catch: () => new Error("Repair operation unavailable") });
export function repairCallbacks(
  owner: Owner,
  id: string,
  valid: () => Promise<boolean>,
): MaintenanceRepairCallbacks {
  const { sql } = owner;
  async function grant(job: string) {
    if (owner.writesStopped?.() || id !== job || !(await valid()))
      throw new Error("Unbound repair");
    const [record] = await Effect.runPromise(
      sql<RecordRow>`SELECT i.evidence,i.created,j.evidence_digest AS digest,i.installation,j.revision,j.deadline_at AS deadline FROM maintenance_incidents i JOIN maintenance_repair_jobs j ON j.incident_id=i.id WHERE i.id=${id} AND i.state='repairing' AND i.expires>${Date.now()} AND j.state IN ('claimed','running') AND j.grant_generation=1`,
    );
    if (!record?.evidence || !(Date.parse(record.deadline) > Date.now()))
      throw new Error("Inactive repair");
    const snapshot = await owner.events.archive?.read(
      id,
      record.evidence,
      record.digest,
      record.created,
    );
    if (!snapshot || !(await valid())) throw new Error("Private evidence unavailable");
    const [active] = await Effect.runPromise(
      sql`SELECT 1 FROM maintenance_incidents i JOIN maintenance_repair_jobs j ON j.incident_id=i.id WHERE i.id=${id} AND i.state='repairing' AND i.expires>${Date.now()} AND j.state='running' AND j.grant_generation=1 AND j.deadline_at>${new Date().toISOString()} AND i.evidence=${record.evidence}`,
    );
    if (owner.writesStopped?.() || !active) throw new Error("Repair grant revoked");
    const evidence = JSON.parse(record.evidence) as Evidence;
    return { record, evidence, snapshot };
  }
  async function probe(job: string): Promise<MaintenanceRepairProbe> {
    const { record, evidence } = await grant(job);
    const row = await getSelected(owner, record.installation);
    const revision = record.revision;
    if (!row || !evidence.version)
      return { revision, state: "unavailable", safeFacts: ["missing-owner"] };
    if (row.evidence !== evidence.owner)
      return { revision, state: "changed-owner", safeFacts: ["owner-changed"] };
    if (await activeVersionVerified(owner, row, evidence.version))
      return { revision, state: "already-fixed", safeFacts: ["verified-installation"] };
    if (evidence.phase === "uncertain")
      return { revision, state: "uncertain", safeFacts: ["unknown-effect"] };
    return {
      revision,
      state: "failed",
      safeFacts: [
        row.program.available === evidence.version ? "same-candidate" : "candidate-unavailable",
      ],
    };
  }
  return {
    readIncident: (input) =>
      safe(async () => {
        const { snapshot } = await grant(input.repairJobId);
        const { nextCursor, ...page } = formatMaintenanceEvidencePage(
          snapshot,
          input.cursor,
          Math.min(input.maxBytes, 8192),
        );
        return { ...page, ...(nextCursor ? { nextCursor: evidenceCursor(nextCursor) } : {}) };
      }),
    probeOriginalOwner: (input) => safe(() => probe(input.repairJobId)),
    reconcileReceipt: (input) =>
      safe(async () => {
        const { record } = await grant(input.repairJobId);
        const [existing] = await Effect.runPromise(
          sql<{
            phase: string;
          }>`SELECT phase FROM maintenance_receipts WHERE id=${fingerprint("retry", id)}`,
        );
        return {
          actionId: input.actionId,
          revision: record.revision,
          state:
            existing?.phase === "verified"
              ? ("committed" as const)
              : existing
                ? ("uncertain" as const)
                : ("proven-absent" as const),
        };
      }),
    quarantineOwnedPartial: (input) =>
      safe(async () => {
        const { record, evidence, snapshot } = await grant(input.repairJobId);
        const rejected = {
          actionId: input.actionId,
          revision: record.revision,
          state: "rejected" as const,
        };
        const jobId = /^copilot:([a-f0-9-]{36}):error$/.exec(id)?.[1];
        const options: unknown = JSON.parse(snapshot.json)?.evidence?.recoveryOptions;
        if (
          !jobId ||
          record.installation !== "copilot" ||
          evidence.phase !== "error" ||
          record.revision !== input.expectedRevision ||
          !Array.isArray(options) ||
          !options.includes(input.receiptId)
        )
          return rejected;
        const result = await quarantineCopilotOwnedPartial({
          jobId,
          receiptId: input.receiptId,
          authorize: async () => {
            const row = await getSelected(owner, "copilot");
            if (
              !row ||
              row.program.installer !== "bigbud managed" ||
              row.evidence !== evidence.owner ||
              row.program.available !== evidence.version
            )
              return false;
            return (await grant(id)).record.revision === input.expectedRevision;
          },
        });
        if (result.state !== "quarantined") return rejected;
        return {
          actionId: input.actionId,
          revision: record.revision + 1,
          receiptId: input.receiptId,
          state: "committed" as const,
        };
      }),
    refreshTrustedMetadata: (input) =>
      safe(async () => {
        const { record, evidence } = await grant(input.repairJobId);
        if (
          record.installation === "desktop" &&
          owner.desktop.facts()?.state.status !== "downloaded"
        )
          await owner.desktop.run("check", null, Date.now() + 5000);
        const row = await getSelected(owner, record.installation);
        return {
          revision: record.revision,
          candidateAvailable:
            !!row &&
            row.evidence === evidence.owner &&
            !!row.program.available &&
            row.program.available === evidence.version,
          safeFactCodes: ["owner-probe"],
        };
      }),
    retryOriginalTransaction: (input) =>
      safe(async () => {
        const { record, evidence } = await grant(input.repairJobId);
        const row = await getSelected(owner, record.installation);
        const base = { revision: record.revision, actionId: input.actionId };
        if (
          record.revision !== input.expectedRevision ||
          !row ||
          !(await resourcesAllow(owner, await Effect.runPromise(owner.policy.read))) ||
          row.evidence !== evidence.owner ||
          row.program.available !== evidence.version ||
          row.external?.candidate.digest !== evidence.candidateDigest ||
          !row.program.canUpdate ||
          !["failed", "error"].includes(evidence.phase ?? "")
        )
          return { ...base, state: "rejected" as const };
        const key = fingerprint("retry", id);
        const written = await Effect.runPromise(
          sql`INSERT OR IGNORE INTO maintenance_receipts(id,version,phase,updated) VALUES(${key},${evidence.version ?? null},'intent',${Date.now()}) RETURNING id`,
        );
        if (!written.length) return { ...base, state: "uncertain" as const };
        const outcome = await perform(
          owner,
          row,
          async () => {
            if (!(await resourcesAllow(owner, await Effect.runPromise(owner.policy.read))))
              return false;
            await grant(id);
            return true;
          },
          `repair:${id}`,
        );
        await Effect.runPromise(
          sql`UPDATE maintenance_receipts SET phase=${outcome},updated=${Date.now()} WHERE id=${key}`,
        );
        return {
          ...base,
          receiptId: key,
          state:
            outcome === "verified" || outcome === "staged" || outcome === "started"
              ? ("committed" as const)
              : ("uncertain" as const),
        };
      }),
    verifyHealth: (input) =>
      safe(async (): Promise<MaintenanceRepairVerification> => {
        const status = await probe(input.repairJobId);
        const [receipt] = await Effect.runPromise(
          sql<{
            phase: string;
          }>`SELECT phase FROM maintenance_receipts WHERE id=${fingerprint("retry", id)}`,
        );
        const fixed = status.state === "already-fixed";
        const waiting = receipt?.phase === "staged" || receipt?.phase === "started";
        return {
          revision: status.revision,
          outcome: fixed ? "verified-resolved" : waiting ? "waiting-for-activation" : "unresolved",
          receiptIds: fixed ? [fingerprint("verified", id)] : [],
          factCodes: status.safeFacts,
        };
      }),
  };
}
