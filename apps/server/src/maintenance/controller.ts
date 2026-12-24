import { maintenanceHandlers } from "./dispatch.ts";
import { programChecks, RemoteCheckFailure } from "./checks.program.ts";
import { managedBackendInventory } from "./managedBackend.ts";
import { revokeMaintenanceWrites, stopMessage } from "./stop.ts";
import { withPolicyFence } from "./policyFence.ts";
import { receiveObservation } from "./observations.ts";
import { randomUUID } from "node:crypto";
import * as Effect from "effect/Effect";
import type {
  MaintenanceInput,
  MaintenanceSnapshot,
} from "@bigbud/contracts/server/maintenance.ts";
import type { Owner } from "./owner.ts";
import {
  fingerprint,
  desktopInstallation,
  inventory,
  remoteId,
  remoteInstallation,
  type Installation,
} from "./inventory.ts";
import { allowed, cancelDownload, enqueue, getSelected, notice } from "./operations.ts";
import { NativeWorkerUnavailable } from "../delivery/native.ts";
import type { DeliveryRuntimeShape } from "../delivery/live.ts";
import { maintenanceOwner } from "./events.ts";
import { followRepairs } from "./repairThread/RepairThread.confirm.ts";
import { repairIncidents, repairOutputs } from "./repairThread/RepairThread.draft.ts";
import { decideNewIncidents } from "./repairThread/RepairThread.send.ts";
import { updatableTools } from "./tools.ts";
import {
  ownCommandsSupported,
  removeOwnCommand,
  saveOwnCommand,
  withOwnCommands,
} from "./ownCommand.ts";
import { ownCommandStore } from "./ownCommand.store.ts";
import { approveOperation, cancelOperation } from "./update/Operation.ts";
import { operationStore } from "./update/Operation.store.ts";
import { resumeReconnecting } from "./update/Operation.service.ts";
import { withOperation } from "./update/Operation.view.ts";
import { observeCopilot } from "./copilot.ts";

const run = Effect.runPromise;
/** These revoke an app update that was waiting for the user to quit under the old settings. */
const changesPolicy = new Set<MaintenanceInput["action"]>([
  "toggle",
  "toggleChecks",
  "settings",
  "skip",
  "saveCommand",
  "removeCommand",
]);
export function controller(
  owner: Owner,
  delivery: DeliveryRuntimeShape,
  assertHeld: () => Promise<void>,
) {
  const { sql, events, policy, desktop, remote } = owner;
  const outputs = repairOutputs(owner);
  const handlers = maintenanceHandlers(owner, outputs, assertHeld);
  let stopped = false;
  let revoked = false;
  let replayGap = false;
  let scheduled = false;
  let reserved = false;
  let reservationTimeout: ReturnType<typeof setTimeout> | undefined;
  let warning: string | null = null;
  let lastRun = 0;
  const checks = programChecks(owner);
  let lastInventory = 0;
  let observedAt = 0;
  let programs: Installation[] = [];
  let pending: Promise<Installation[]> | undefined;
  const { remoteState } = checks;
  owner.toolChanged = (id) => {
    checks.forget(id);
    lastInventory = 0;
    lastRun = 0;
    for (const provider of updatableTools.get(id)?.providers ?? [])
      void run(owner.registry.refresh(provider)).catch(() => undefined);
  };
  const selectedTargets = new Map<string, Installation>();
  async function refresh(force = false) {
    if (pending) return pending;
    if (!force && programs.length && Date.now() - lastInventory < 60000) return programs;
    pending = (async () => {
      const settings = await run(owner.serverSettings.getSettings);
      const rows = await inventory(settings, await run(owner.registry.getProviders));
      const targets = (await remote?.listEligibleTargets?.().catch(() => [])) ?? [];
      rows.push(
        ...(await managedBackendInventory(owner.managedBackends).catch(() => {
          warning = "Cached backend status is unavailable.";
          return [];
        })),
      );
      selectedTargets.clear();
      for (const target of targets) {
        const row = remoteInstallation(target);
        selectedTargets.set(target.executionTargetId, row);
        rows.push(row);
      }
      programs = withOwnCommands(rows, await run(ownCommandStore(sql).list));
      lastInventory = Date.now();
      return programs;
    })().finally(() => {
      pending = undefined;
    });
    return pending;
  }
  remote?.setMaintenancePolicy?.(async (input) => {
    if (stopped || reserved) return { allowed: false };
    if (input.action === "activated") {
      const target = remoteInstallation(input.target);
      const id = target.program.id;
      remoteState.set(id, {
        installed: input.version,
        running: input.version,
        available: null,
        status: "Connected",
      });
      await run(
        events.publish(
          notice(
            target,
            fingerprint(id, input.buildId),
            "success",
            "Remote agent updated",
            `Version ${input.version} is active on ${target.program.host}.`,
          ),
        ),
      );
      return { allowed: false };
    }
    const row =
      input.action === "preflight"
        ? selectedTargets.get(input.executionTargetId)
        : selectedTargets.get(input.target.executionTargetId);
    if (!row || (input.action !== "preflight" && row.program.id !== remoteId(input.target)))
      return { allowed: false };
    const state = await run(policy.read);
    if (owner.writesStopped?.() || !(await allowed(owner, row, state))) return { allowed: false };
    return { allowed: true, policyRevision: String(state.revision) };
  });
  async function scan(manual: boolean) {
    if (stopped || scheduled || reserved) return;
    const facts = desktop.facts();
    if (!facts) return;
    scheduled = true;
    try {
      const state = await run(policy.read);
      const desktopCheck = await checks.scanDesktop(state, manual);
      if (stopped) return;
      warning = desktopCheck.warning;
      if (!desktopCheck.proceed) {
        for (const row of await refresh()) await checks.ready(row, state);
        return;
      }
      const fresh = desktop.facts();
      if (!fresh || stopped) return;
      const rows: Installation[] = [desktopInstallation(fresh), ...(await refresh(manual))];
      for (const row of rows) {
        if (stopped || reserved) return;
        try {
          await checks.scanRow(row, state, manual);
        } catch (error) {
          if (!(error instanceof RemoteCheckFailure)) throw error;
          remoteState.set(row.program.id, { status: "Check unavailable", available: null });
          warning = "Some remote agents could not be checked. Maintenance will try again.";
        }
      }
    } catch (error) {
      warning =
        error instanceof NativeWorkerUnavailable
          ? "The maintenance helper is missing or could not be verified. Restart bigbud after rebuilding or reinstalling it."
          : "Maintenance is temporarily unavailable. No unverified updates will run.";
    } finally {
      lastRun = Date.now();
      scheduled = false;
    }
  }
  let consuming = false;
  async function tick() {
    if (stopped || reserved || consuming) return;
    consuming = true;
    try {
      if (!revoked && owner.writesStopped?.()) {
        await run(revokeMaintenanceWrites(sql));
        revoked = true;
        void desktop.run("deny-quit", null, 0);
      }
      replayGap = !(await run(events.consume()));
      await decideNewIncidents(owner);
      if (Date.now() - observedAt >= 30000) {
        observedAt = Date.now();
        await observeCopilot(owner).catch(() => {
          warning = "Copilot status could not be verified.";
        });
        await followRepairs(owner);
        await run(events.clean(Date.now()));
      }
      if (Date.now() - lastRun >= 30000 && !stopped) void scan(false);
    } catch {
      warning = "Maintenance history is temporarily unavailable.";
    } finally {
      consuming = false;
    }
  }
  async function snapshot(): Promise<MaintenanceSnapshot> {
    const saved = await run(policy.read);
    const facts = desktop.facts();
    const items = [...(facts ? [desktopInstallation(facts)] : []), ...(await refresh())];
    const data = await run(events.snapshot());
    const active = await run(operationStore(sql).active);
    return {
      policy: saved.policy,
      revision: saved.revision,
      programs: items.map((row) => withOperation(checks.describe(row, saved), active)),
      ...data,
      incidents: await repairIncidents(owner, outputs),
      warning: owner.writesStopped?.()
        ? stopMessage
        : replayGap
          ? "Notification history is incomplete. Delivery is paused until the missing records are recovered."
          : warning,
      canAddTools: ownCommandsSupported(),
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    };
  }
  async function request(input: MaintenanceInput) {
    if (stopped || reserved) throw new Error("Backend stopping");
    if (input.action === "snapshot") return snapshot();
    if (owner.writesStopped?.() && ["update", "retry", "approve"].includes(input.action))
      throw new Error(stopMessage);
    if (input.action === "settings")
      await withPolicyFence(() => run(policy.write(input.revision, input.policy)));
    else if (input.action === "check") void scan(true);
    else if (input.action === "checkProgram" || input.action === "toggleChecks") {
      const id = input.installationId;
      const row =
        id === "desktop"
          ? await getSelected(owner, id)
          : (await refresh(input.action === "checkProgram")).find((item) => item.program.id === id);
      const saved = await run(policy.read);
      if (!row || !checks.describe(row, saved).canCheck || stopped || reserved)
        throw new Error("Check unavailable");
      if (input.action === "toggleChecks") {
        await withPolicyFence(() =>
          run(policy.write(input.revision, saved.policy, { id, checks: input.enabled })),
        );
      } else {
        await checks.checkOne(row, saved);
        return snapshot();
      }
    } else if (input.action === "ack")
      await run(sql`UPDATE maintenance_notifications SET seen=1 WHERE id=${input.eventId}`);
    else if (input.action === "present")
      // A route may be a transient draft. Never create it merely to deliver a result.
      await run(
        sql`UPDATE maintenance_incidents SET state='presented',origin=(SELECT thread_id FROM projection_threads WHERE thread_id=${input.threadId} AND deleted_at IS NULL) WHERE id=${input.incidentId} AND state='new'`,
      );
    else if (input.action === "dismiss")
      await run(
        sql`UPDATE maintenance_incidents SET state='dismissed' WHERE id=${input.incidentId} AND state IN ('presented','new','blocked')`,
      );
    else if (input.action === "approve")
      await approveOperation(owner, input.operationId, input.digest);
    else if (input.action === "cancelOperation") await cancelOperation(owner, input.operationId);
    else if (input.action === "saveCommand") {
      const rows = await refresh();
      const id = await withPolicyFence(() => saveOwnCommand(owner, rows, input));
      // An inventory that started before the save would not know this command yet.
      await pending?.catch(() => undefined);
      const row = (await refresh(true)).find((item) => item.program.id === id);
      // The row is ready for Update now in this answer. If this fails, the next scan retries.
      if (row) await checks.look(row, await run(policy.read)).catch(() => undefined);
    } else if (input.action === "removeCommand")
      await withPolicyFence(() => removeOwnCommand(owner, input.installationId));
    else if ("installationId" in input) {
      const row = await getSelected(owner, input.installationId);
      if (!row) throw new Error("Installation unavailable");
      const saved = await run(policy.read);
      const p = row.program;
      if (input.action === "toggle" && p.canToggle) {
        await withPolicyFence(() =>
          run(
            policy.write(input.revision, saved.policy, {
              id: p.id,
              evidence: row.evidence,
              enabled: input.enabled,
            }),
          ),
        );
      } else if (input.action === "skip" && p.available)
        await withPolicyFence(() =>
          run(policy.record(p.id, row.evidence, null, p.available ?? undefined)),
        );
      else if ((input.action === "retry" || input.action === "update") && p.canUpdate)
        await enqueue(owner, row, saved, true);
      else if (input.action === "cancel" && p.id === "copilot") await cancelDownload();
      else throw new Error("Action not available");
    }
    if (changesPolicy.has(input.action)) {
      lastRun = 0;
      await desktop.run("deny-quit", null, 0);
    }
    void tick();
    return snapshot();
  }
  void run(resumeReconnecting(owner)).catch(() => undefined);
  const stopDelivery = delivery.register(
    maintenanceOwner,
    handlers,
    () => {
      warning = "Queued maintenance is waiting for the delivery service.";
    },
    () => !stopped && !reserved && !!desktop.facts(),
  );
  const interval = setInterval(() => void tick(), 5000);
  interval.unref();
  desktop.start({
    request,
    changed: () => {
      if (!lastRun) void tick();
    },
    async control(command) {
      if (command.action === "release") {
        if (!reserved) return false;
        clearTimeout(reservationTimeout);
        reserved = false;
        await owner.release();
        return true;
      }
      const app = desktopInstallation(command.facts);
      if (command.action === "observation" && command.observation)
        return receiveObservation(owner, app, command.observation);
      if (command.action === "receipt" && command.receipt) {
        const { id, version, installed, operationId, channel } = command.receipt;
        const ok = installed && command.facts.state.currentVersion === version;
        await run(
          events.publish(
            notice(
              app,
              id,
              ok ? "success" : "error",
              ok ? "bigbud updated" : "bigbud couldn’t update",
              ok ? `Running ${version}.` : "The expected version did not start.",
            ),
            { phase: "activation", version, owner: app.evidence, operationId, channel },
          ),
        );
        return true;
      }
      if (
        command.action !== "reserve" ||
        reserved ||
        scheduled ||
        !command.facts.state.downloadedVersion
      )
        return false;
      const s = await run(policy.read);
      if (!(await allowed(owner, app, s))) return false;
      reserved = true;
      if (!(await owner.reserve().catch(() => false))) {
        reserved = false;
        return false;
      }
      reservationTimeout = setTimeout(() => {
        reserved = false;
      }, 30000);
      reservationTimeout.unref();
      await run(
        events.publish(
          notice(
            app,
            randomUUID(),
            "info",
            "Installing bigbud",
            "Finishing the update as you quit.",
          ),
        ),
      );
      return true;
    },
  });
  return async () => {
    stopped = true;
    clearInterval(interval);
    clearTimeout(reservationTimeout);
    remote?.setMaintenancePolicy?.(undefined);
    desktop.close();
    await stopDelivery();
  };
}
