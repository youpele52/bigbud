import { postponeDownload, retryAttempt, type UpdateReceipt } from "./downloadRetry.ts";
import { recoverInterrupted, classify } from "./recovery.ts";
import { upgradeOhMyPi } from "./external.ohMyPi.ts";
import { upgradeExternal } from "./external.ts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { randomUUID } from "node:crypto";
import { copilotRuntimeRoot } from "@bigbud/shared/copilotRuntime.paths";
import { withCopilotRuntimeLock } from "@bigbud/shared/copilotRuntime.storage";
import {
  cancelCopilotJob,
  readCopilotJob,
  startCopilotJob,
} from "../provider/Layers/Copilot/Runtime.jobs.ts";
import type { MaintenanceNotice } from "@bigbud/contracts/server/maintenance.ts";
import { isSshTargetDisconnected } from "../ssh/sshTargetDisconnects.ts";
import type { Owner } from "./owner.ts";
import {
  remoteId,
  type Installation,
  fingerprint,
  desktopInstallation,
  managedCopilot,
  remoteInstallation,
  applyPolicy,
} from "./inventory.ts";
import { checksEnabled, schedule, type PolicySnapshot } from "./policy.ts";
import type { DeliveryHandler } from "../delivery/dispatcher.ts";
import { maintenanceOwner } from "./events.ts";

const run = Effect.runPromise;
const intent = Schema.Struct({
  id: Schema.String,
  version: Schema.NullOr(Schema.String),
  evidence: Schema.String,
  candidateDigest: Schema.optional(Schema.String),
  manual: Schema.Boolean,
  revision: Schema.Int,
  expires: Schema.Number,
});
export function notice(
  row: Installation,
  key: string,
  type: MaintenanceNotice["type"],
  title: string,
  description: string,
): MaintenanceNotice {
  return {
    id: key,
    installationId: row.program.id,
    type,
    title,
    description,
    timestamp: Date.now(),
  };
}
const networkCost = Schema.decodeUnknownSync(
  Schema.Struct({
    owner_generation: Schema.Literal(1),
    outcome: Schema.Struct({
      kind: Schema.Literal("network_cost"),
      data: Schema.NullOr(Schema.Boolean),
    }),
  }),
);
export async function resourcesAllow(owner: Owner, s: PolicySnapshot) {
  const facts = owner.desktop.facts();
  if (!facts?.online || (facts.battery && !s.policy.allowBattery)) return false;
  if (s.policy.allowMetered) return true;
  if (facts.metered !== null) return !facts.metered;
  const response = await owner.request({
    protocol_version: 1,
    owner_generation: 1,
    action: "network_cost",
  });
  return networkCost(response).outcome.data !== true;
}
export async function allowed(owner: Owner, row: Installation, s: PolicySnapshot) {
  const item = s.items.get(row.program.id);
  if (
    owner.writesStopped?.() ||
    !s.policy.checks ||
    !checksEnabled(s, row.program.id) ||
    !applyPolicy(row, s).enabled ||
    (item?.skipped && item.skipped === row.program.available)
  )
    return false;
  return (
    (await schedule(owner.request, s.policy, item?.checked ?? null)).within_window &&
    resourcesAllow(owner, s)
  );
}
export async function enqueue(owner: Owner, row: Installation, s: PolicySnapshot, manual: boolean) {
  if (owner.writesStopped?.()) return;
  const { id, available } = row.program;
  const key = manual
    ? randomUUID()
    : fingerprint(
        id,
        row.evidence,
        available,
        s.revision,
        row.target ? s.items.get(id)?.checked : null,
        ...(row.external ? [row.external.candidate.digest] : []),
      );
  const job = {
    id,
    version: available,
    evidence: row.evidence,
    candidateDigest: row.external?.candidate.digest,
    manual,
    revision: s.revision,
    expires: manual ? Date.now() + 600_000 : 0,
  };
  const { sql } = owner;
  await run(
    sql.withTransaction(
      Effect.gen(function* () {
        const pending =
          yield* sql`SELECT 1 FROM delivery_jobs WHERE owner=${maintenanceOwner} AND kind='update' AND state IN ('ready','leased') AND json_extract(payload,'$.id')=${id} LIMIT 1`;
        if (!pending.length)
          yield* owner.events.store.enqueue(key, "update", JSON.stringify(job), Date.now());
      }),
    ),
  );
}
export async function cancelDownload() {
  const root = copilotRuntimeRoot();
  const job = await withCopilotRuntimeLock(root, () => readCopilotJob(root));
  if (job?.operation === "install" && job.phase === "downloading")
    await cancelCopilotJob(root, job.id);
}
export async function getSelected(owner: Owner, id: string): Promise<Installation | undefined> {
  if (id === "desktop") {
    const facts = owner.desktop.facts();
    return facts ? desktopInstallation(facts) : undefined;
  }
  if (id === "copilot") return managedCopilot(await run(owner.serverSettings.getSettings));
  if (!id.startsWith("remote:")) return owner.external.get(id);
  const target = (await owner.remote?.listEligibleTargets())?.find(
    (value) => remoteId(value) === id,
  );
  return target && !isSshTargetDisconnected(target.executionTargetId)
    ? remoteInstallation(target)
    : undefined;
}
export async function perform(
  owner: Owner,
  row: Installation,
  verifyGrant: () => Promise<boolean>,
  operationId: string,
) {
  if (owner.writesStopped?.()) return "deferred";
  const { program: p, target } = row;
  if (target && owner.remote) {
    if (!(await verifyGrant()) || owner.writesStopped?.()) return "deferred";
    await owner.remote.prepareScheduledCandidate(target);
    const result = await owner.remote.getStatus(target.executionTargetId);
    if (result.phase === "ready-for-reconnect") return "staged";
    if (result.phase === "failed-using-stable") return "failed";
    if (result.phase === "connected") return "current";
    return "deferred";
  }
  if (!p.canUpdate || !p.available) return "deferred";
  if (p.id === "ohMyPi") return upgradeOhMyPi(owner, row, verifyGrant, operationId);
  if (row.external) return upgradeExternal(owner, row, verifyGrant, operationId);
  if (p.id === "desktop") {
    const generation = owner.desktop.facts()?.policyGeneration;
    if (!(await verifyGrant()) || owner.writesStopped?.()) return "deferred";
    const accepted = await owner.desktop.run(
      "download",
      p.available,
      Date.now() + 5000,
      operationId,
      generation,
    );
    const facts = owner.desktop.facts();
    if (facts?.state.downloadedVersion === p.available) return "staged";
    if (!accepted) return "deferred";
    if (!facts || facts.state.status === "downloading") return "uncertain";
    const last = facts.lastDownload;
    if (
      last?.id === `${operationId}:offline` &&
      last.phase === "offline" &&
      last.version === p.available
    )
      return "offline";
    if (!facts.online) return "uncertain";
    return "failed";
  }
  if (p.id === "copilot") {
    const repairJobId = /^repair:copilot:([a-f0-9-]{36}):error$/.exec(operationId)?.[1];
    if (operationId.startsWith("repair:") && !repairJobId) return "deferred";
    const started = await startCopilotJob(copilotRuntimeRoot(), false, {
      authorize: verifyGrant,
      writesStopped: () => !!owner.writesStopped?.(),
      ...(repairJobId
        ? {
            retry: {
              originalId: repairJobId,
              bind: async (jobId: string) => {
                await run(
                  owner.sql`INSERT INTO maintenance_copilot_retries(job_id,incident_id) VALUES(${jobId},${operationId.slice(7)})`,
                );
              },
            },
          }
        : {}),
    });
    return started ? "started" : "deferred";
  }
  return "deferred";
}
export function updateHandler(owner: Owner): DeliveryHandler {
  const { sql, events } = owner;
  return async (job, valid) => {
    const data = Schema.decodeUnknownSync(intent)(JSON.parse(job.payload));
    const row = await getSelected(owner, data.id);
    const [receipt] = await run(
      sql<UpdateReceipt>`SELECT phase,updated FROM maintenance_receipts WHERE id=${job.id}`,
    );
    const attempt = retryAttempt(receipt);
    if (receipt && attempt === 1)
      return ["started", "probing-1", "probing-2"].includes(receipt.phase)
        ? recoverInterrupted(owner, job, row, data.version, data.evidence, receipt.phase)
        : "delivered";
    if (
      (data.manual && Date.now() >= data.expires) ||
      (await run(owner.policy.read)).revision !== data.revision
    )
      return "permanent_failure";
    if (!row || (receipt && receipt.updated > Date.now())) return "deferred";
    if (row.evidence !== data.evidence || row.external?.candidate.digest !== data.candidateDigest)
      return "permanent_failure";
    if (row.program.available !== data.version) {
      if (data.id === "desktop" && owner.desktop.facts()?.state.status === "idle")
        return "deferred";
      return "permanent_failure";
    }
    const eligible = async () => {
      const s = await run(owner.policy.read);
      if (s.revision !== data.revision || !(await valid()) || owner.writesStopped?.()) return false;
      if (data.manual) return data.expires > Date.now() && resourcesAllow(owner, s);
      if (
        !applyPolicy(row, s).enabled ||
        (s.items.get(data.id)?.skipped === data.version && data.version !== null)
      )
        return false;
      return allowed(owner, row, s);
    };
    if (
      !data.manual &&
      data.version &&
      (await run(owner.policy.read)).items.get(data.id)?.skipped === data.version
    )
      return "permanent_failure";
    if (!(await eligible())) return "deferred";
    const p = row.program;
    const begin = await run(
      sql.withTransaction(
        Effect.gen(function* () {
          const added = receipt
            ? yield* sql`UPDATE maintenance_receipts SET phase='started',updated=${Date.now()} WHERE id=${job.id} AND phase=${receipt.phase} AND updated=${receipt.updated} RETURNING id`
            : yield* sql`INSERT OR IGNORE INTO maintenance_receipts(id,phase,version,updated) VALUES(${job.id},'started',${data.version},${Date.now()}) RETURNING id`;
          if (!added.length) return false;
          yield* events.publish(
            notice(
              row,
              `${job.id}:start`,
              "info",
              `Updating ${p.name}`,
              `Working in the background on ${p.host}.`,
            ),
          );
          return true;
        }),
      ),
    );
    if (!begin) return "permanent_failure";
    const result = await perform(owner, row, eligible, job.id).catch(() => "uncertain");
    if (result === "offline") return postponeDownload(owner, row, job.id, attempt);
    const severity = await classify(owner, job.id, result, attempt);
    if (severity === "deferred_uncertain") return "deferred";
    if (result === "deferred") {
      if (receipt)
        await run(
          sql`UPDATE maintenance_receipts SET phase=${receipt.phase},updated=${receipt.updated} WHERE id=${job.id} AND phase='started'`,
        );
      else await run(sql`DELETE FROM maintenance_receipts WHERE id=${job.id} AND phase='started'`);
      return "deferred";
    }
    const error = severity === "terminal_incident";
    const failed =
      result === "rejected"
        ? `${p.name} update postponed`
        : error
          ? `${p.name} couldn’t update`
          : result === "verified"
            ? `${p.name} updated to ${data.version ?? p.installed ?? "the requested version"}`
            : result === "current"
              ? `${p.name} is current`
              : result === "started"
                ? "Installation started"
                : "Update prepared";
    const message =
      result === "rejected"
        ? "The installer could not confirm a safe update. Check again in Maintenance."
        : error
          ? "Check Maintenance for the next step."
          : result === "staged"
            ? row.target
              ? "Ready for the next safe reconnect."
              : "Ready for a safe quit."
            : p.name;
    const commitNotice = await events.prepare(
      notice(
        row,
        job.id,
        error
          ? "error"
          : result === "verified"
            ? "success"
            : result === "rejected"
              ? "warning"
              : "info",
        failed,
        message,
      ),
      {
        installationId: p.id,
        version: data.version,
        installed: p.installed,
        code:
          owner.desktop.facts()?.lastDownload?.id === job.id
            ? owner.desktop.facts()?.lastDownload?.code
            : null,
        intendedDigest: data.candidateDigest,
        owner: row.evidence,
        installer: p.installer,
        phase: result,
        attempt,
        platform: process.platform,
        arch: process.arch,
        revision: data.revision,
      },
    );
    await run(
      sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`UPDATE maintenance_receipts SET phase=${result},updated=${Date.now()} WHERE id=${job.id}`;
          if (result !== "started") yield* commitNotice;
          if (result !== "rejected")
            yield* owner.policy.record(
              p.id,
              row.evidence,
              Date.now(),
              error ? (data.version ?? undefined) : undefined,
            );
        }),
      ),
    );
    return error ? "permanent_failure" : "delivered";
  };
}
