import { withPolicyFence } from "./policyFence.ts";
import { stagedDesktopOperation } from "./staged.ts";
import { receiveObservation } from "./observations.ts";
import { collectActivations, reportHandler } from "./activation.ts";
import { randomUUID } from "node:crypto";
import * as Effect from "effect/Effect";
import type {
  MaintenanceInput,
  MaintenanceSnapshot,
  MaintenanceProgram,
} from "@bigbud/contracts/server/maintenance.ts";
import type { Owner } from "./owner.ts";
import { schedule, intervalPending } from "./policy.ts";
import {
  fingerprint,
  applyPolicy,
  desktopInstallation,
  inventory,
  remoteId,
  remoteInstallation,
  type Installation,
} from "./inventory.ts";
import {
  allowed,
  cancelDownload,
  enqueue,
  getSelected,
  notice,
  updateHandler,
} from "./operations.ts";
import type { DeliveryRuntimeShape } from "../delivery/live.ts";
import { maintenanceOwner } from "./events.ts";
import { incidentCommand, repairHandler } from "./repairs.ts";
import { observeCopilot } from "./copilot.ts";
import { checkExternal } from "./external.ts";

const run = Effect.runPromise;
export function controller(owner: Owner, delivery: DeliveryRuntimeShape) {
  const { sql, events, policy, desktop, remote } = owner;
  const repairs = repairHandler(owner);
  const handlers = { update: updateHandler(owner), repair: repairs, report: reportHandler(owner) };
  let stopped = false;
  let scheduled = false;
  let reserved = false;
  let reservationTimeout: ReturnType<typeof setTimeout> | undefined;
  let warning: string | null = null;
  let lastRun = 0;
  let retryCheckAt = 0;
  let lastInventory = 0;
  let observedAt = 0;
  let programs: Installation[] = [];
  let pending: Promise<Installation[]> | undefined;
  const next = new Map<string, number>();
  const remoteState = new Map<string, Partial<MaintenanceProgram>>();
  const selectedTargets = new Map<string, Installation>();
  async function refresh(force = false) {
    if (pending) return pending;
    if (!force && programs.length && Date.now() - lastInventory < 60000) return programs;
    pending = (async () => {
      const settings = await run(owner.serverSettings.getSettings);
      const rows = await inventory(settings, await run(owner.registry.getProviders));
      const targets = (await remote?.listEligibleTargets?.().catch(() => [])) ?? [];
      selectedTargets.clear();
      for (const target of targets) {
        const row = remoteInstallation(target);
        selectedTargets.set(target.executionTargetId, row);
        rows.push(row);
      }
      programs = rows;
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
    if (!(await allowed(owner, row, state))) return { allowed: false };
    return { allowed: true, policyRevision: String(state.revision) };
  });
  async function scan(manual: boolean) {
    if (stopped || scheduled || reserved) return;
    const facts = desktop.facts();
    if (!facts) return;
    scheduled = true;
    try {
      const state = await run(policy.read);
      const pref = state.policy;
      const current = desktopInstallation(facts);
      const window = await schedule(
        owner.request,
        pref,
        state.items.get("desktop")?.checked ?? null,
      );
      warning = null;
      if (stopped) return;
      if (window.next_due_unix_seconds) next.set("desktop", window.next_due_unix_seconds * 1000);
      if (facts.state.status === "downloaded") {
        const operation = await run(
          stagedDesktopOperation(sql, facts.state.downloadedVersion, current.evidence),
        );
        const permitted = !!operation && (await allowed(owner, current, state));
        await desktop.run(
          permitted ? "allow-quit" : "deny-quit",
          facts.state.downloadedVersion,
          Date.now() + 45000,
          operation,
          facts.policyGeneration,
        );
      }
      if (!facts.online || (!manual && !pref.checks)) return;
      if (
        facts.state.enabled &&
        (manual ||
          (Date.now() >= retryCheckAt &&
            (window.is_due ||
              (facts.state.status === "idle" && !!state.items.get("desktop")?.offered)))) &&
        !["downloading", "downloaded", "installing"].includes(facts.state.status)
      ) {
        await desktop.run("check", null, Date.now() + 10000);
        const result = desktop.facts()?.state;
        if (result && ["available", "up-to-date"].includes(result.status))
          await run(policy.checkedOffer("desktop", current.evidence, result.availableVersion));
        else {
          retryCheckAt = Date.now() + 300000;
          warning = "Update check postponed. Maintenance will try again.";
        }
      }
      const fresh = desktop.facts();
      if (!fresh || stopped) return;
      const rows: Installation[] = [desktopInstallation(fresh), ...(await refresh(manual))];
      for (const row of rows) {
        if (stopped || reserved) return;
        let p = row.program;
        if (!p.canToggle) {
          const cached = owner.external.get(p.id);
          if (
            !manual &&
            cached &&
            cached.program.path === p.path &&
            cached.program.lastChecked &&
            intervalPending(cached.program.lastChecked, pref.intervalDays)
          ) {
            Object.assign(row, cached);
          } else {
            owner.external.delete(p.id);
            await checkExternal(owner, row, manual);
            if (row.program.canToggle) owner.external.set(p.id, row);
          }
          p = row.program;
          if (!p.canToggle) continue;
        }
        if (p.id === "desktop" && !p.available) continue;
        const saved = state.items.get(p.id);
        const due = await schedule(owner.request, pref, saved?.checked ?? null);
        if (due.next_due_unix_seconds) next.set(p.id, due.next_due_unix_seconds * 1000);
        if (manual || !(await allowed(owner, row, state))) continue;
        if (row.target && remote) {
          if (!due.is_due) continue;
          const status = await remote.getStatus(row.target.executionTargetId);
          remoteState.set(p.id, {
            status: status.phase,
            installed: status.currentVersion,
            running: status.currentVersion,
            available:
              status.candidateVersion === status.currentVersion ? null : status.candidateVersion,
          });
          if (status.phase !== "connected") continue;
        } else if (!p.canUpdate) continue;
        await enqueue(owner, row, state, false);
      }
    } catch {
      warning = "Maintenance is temporarily unavailable. No unverified updates will run.";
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
      await run(events.consume());
      if (Date.now() - observedAt >= 30000) {
        observedAt = Date.now();
        await observeCopilot(owner).catch(() => {
          warning = "Copilot status could not be verified.";
        });
        await collectActivations(owner);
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
    return {
      policy: saved.policy,
      revision: saved.revision,
      programs: items.map((row) => {
        const p = applyPolicy(row, saved);
        return Object.assign(p, remoteState.get(p.id), {
          nextCheck: saved.policy.checks ? (next.get(p.id) ?? null) : null,
        });
      }),
      ...data,
      warning,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    };
  }
  async function request(input: MaintenanceInput) {
    if (stopped || reserved) throw new Error("Backend stopping");
    if (input.action === "snapshot") return snapshot();
    if (input.action === "settings")
      await withPolicyFence(() => run(policy.write(input.revision, input.policy)));
    else if (input.action === "check") void scan(true);
    else if (input.action === "ack")
      await run(sql`UPDATE maintenance_notifications SET seen=1 WHERE id=${input.eventId}`);
    else if ("incidentId" in input) await incidentCommand(owner, input);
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
    if (input.action === "toggle" || input.action === "settings" || input.action === "skip") {
      lastRun = 0;
      await desktop.run("deny-quit", null, 0);
    }
    void tick();
    return snapshot();
  }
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
