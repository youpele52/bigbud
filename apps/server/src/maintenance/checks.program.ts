import * as Effect from "effect/Effect";
import type { MaintenanceProgram } from "@bigbud/contracts/server/maintenance.ts";
import { compareRemoteAgentVersions } from "../remote-agent/remoteAgentUpdate.discovery.ts";
import { sourceChecks } from "./checks.ts";
import { checkDesktop } from "./checks.desktop.ts";
import { checkExternal, hasExternalSource } from "./external.ts";
import { checkOwnCommand } from "./ownCommand.ts";
import {
  applyPolicy,
  desktopInstallation,
  fingerprint,
  rowChecksEnabled,
  type Installation,
} from "./inventory.ts";
import { allowed, enqueue, getSelected, notice, resourcesAllow } from "./operations.ts";
import {
  checksEnabled,
  intervalEnd,
  intervalPending,
  schedule,
  type PolicySnapshot,
} from "./policy.ts";
import type { Owner } from "./owner.ts";

const run = Effect.runPromise;
/** Reading a version starts the program, so an unchanged row is not asked again for this long. */
const OWN_COMMAND_LOOK_MS = 60 * 60_000;

// Only target-specific failures are recoverable inside a scan. Native worker and database
// errors must still reach the controller's shared failure handler.
export class RemoteCheckFailure extends Error {}

export function programChecks(owner: Owner) {
  const retries = sourceChecks(owner);
  const next = new Map<string, number>();
  const remoteState = new Map<string, Partial<MaintenanceProgram>>();
  // Inventory is rebuilt independently of checks. Never attach a result to a changed launcher.
  const results = new Map<string, { source: string; row: Installation }>();
  const pending = new Map<string, Promise<Installation>>();
  const looked = new Map<string, number>();
  let desktopPending: ReturnType<typeof checkDesktop> | undefined;
  async function scanDesktop(state: PolicySnapshot, manual: boolean) {
    if (desktopPending) {
      const current = await desktopPending;
      if (!manual || current.checked) return current;
    }
    const facts = owner.desktop.facts();
    if (!facts) throw new Error("Desktop unavailable");
    desktopPending ??= checkDesktop(owner, state, facts, manual, next).finally(() => {
      desktopPending = undefined;
    });
    return desktopPending;
  }
  /** The consent for a user's own command does not name the program, which can move. */
  const sourceOf = (row: Installation) =>
    row.program.ownCommand ? fingerprint(row.evidence, row.program.path) : row.evidence;
  function cached(row: Installation) {
    const result = results.get(row.program.id);
    return result?.source === sourceOf(row) ? result.row : row;
  }
  function describe(row: Installation, state: PolicySnapshot): MaintenanceProgram {
    const p = applyPolicy(cached(row), state);
    if (p.ownCommand) {
      const waits = p.enabled && state.policy.checks && p.lastChecked;
      return {
        ...p,
        canCheck: false,
        nextCheck: waits ? intervalEnd(waits, state.policy.intervalDays) : null,
      };
    }
    const canCheck = p.canCheck ?? hasExternalSource(p);
    return {
      ...p,
      ...remoteState.get(p.id),
      canCheck,
      ...(!canCheck && !p.reason
        ? { checkReason: "Check for updates through the original installer." }
        : {}),
      nextCheck:
        canCheck && state.policy.checks && p.checksEnabled ? (next.get(p.id) ?? null) : null,
    };
  }

  async function remoteStatus(row: Installation, state: PolicySnapshot, manual: boolean) {
    const {
      target,
      program: { id },
    } = row;
    if (!target || !owner.remote || !(await getSelected(owner, id)))
      throw new RemoteCheckFailure("Remote agent unavailable");
    // Inventory and earlier checks can take seconds. Never open SSH on an obsolete opt-in.
    if (!manual && (await run(owner.policy.read)).revision !== state.revision) return;
    const status = await owner.remote.getStatus(target.executionTargetId).catch((cause) => {
      throw new RemoteCheckFailure("Remote status unavailable", { cause });
    });
    if (status.root !== target.root) throw new RemoteCheckFailure("Remote agent changed");
    remoteState.set(id, {
      status: status.phase,
      installed: status.currentVersion,
      running: status.currentVersion,
      available:
        status.candidateVersion === status.currentVersion
          ? null
          : (status.candidateVersion ?? null),
    });
    return status;
  }

  async function probe(row: Installation, state: PolicySnapshot, manual: boolean) {
    const p = row.program;
    const saved = state.items.get(p.id);
    if (p.id === "desktop") {
      const facts = owner.desktop.facts();
      if (!facts) throw new Error("Desktop unavailable");
      const result = await scanDesktop(state, manual);
      if (manual && !result.checked) throw new Error("Desktop check unavailable");
      return desktopInstallation(owner.desktop.facts() ?? facts);
    }
    if (p.ownCommand) {
      const known = results.get(p.id)?.source === sourceOf(row);
      if (!manual && known && Date.now() - (looked.get(p.id) ?? 0) < OWN_COMMAND_LOOK_MS)
        return cached(row);
      const fresh = { ...row, program: { ...p } };
      owner.external.delete(p.id);
      await checkOwnCommand(owner, fresh);
      if (fresh.external) owner.external.set(p.id, fresh);
      results.set(p.id, { source: sourceOf(row), row: fresh });
      looked.set(p.id, Date.now());
      return fresh;
    }
    if (hasExternalSource(p)) {
      const previous = cached(row);
      if (
        !manual &&
        (previous.program.nextCheck !== null
          ? previous.program.nextCheck > Date.now()
          : previous.program.lastChecked &&
            intervalPending(previous.program.lastChecked, state.policy.intervalDays))
      )
        return previous;
      const fresh = { ...row, program: { ...p } };
      owner.external.delete(p.id);
      await checkExternal(owner, fresh, manual, retries);
      if (!fresh.program.canCheck) {
        if (fresh.program.status === "Manual update") {
          fresh.program.canCheck = false;
          fresh.program.checkReason = "Check with the original installer.";
        } else {
          fresh.program.status = "Check unavailable";
          fresh.program.reason ??=
            "Could not verify the update source. Retry or use the original installer.";
        }
      }
      if (fresh.program.nextCheck) next.set(p.id, fresh.program.nextCheck);
      else next.delete(p.id);
      if (fresh.program.canToggle || fresh.program.canUpdate) owner.external.set(p.id, fresh);
      results.set(p.id, { source: row.evidence, row: fresh });
      return fresh;
    }
    if (row.target && owner.remote) {
      let status: Awaited<ReturnType<typeof remoteStatus>>;
      let version: string;
      try {
        status = await remoteStatus(row, state, manual);
        if (status?.phase !== "connected" || !status.currentVersion) {
          if (manual) throw new RemoteCheckFailure("Remote agent unavailable");
          return row;
        }
        if (!manual && (await run(owner.policy.read)).revision !== state.revision) return row;
        if (!owner.remote.checkRelease)
          throw new RemoteCheckFailure("Remote release metadata unavailable");
        version = await owner.remote.checkRelease(row.target).catch((cause) => {
          throw new RemoteCheckFailure("Remote release metadata unavailable", { cause });
        });
      } catch (error) {
        if (manual || !(error instanceof RemoteCheckFailure)) throw error;
        remoteState.set(p.id, {
          ...remoteState.get(p.id),
          status: "Check unavailable",
          available: null,
        });
        next.set(p.id, await retries.postpone(row, state.policy, true));
        return row;
      }
      if (await retries.pending(row)) await retries.clear(row);
      next.delete(p.id);
      const available =
        compareRemoteAgentVersions(version, status.currentVersion) > 0 ? version : null;
      remoteState.set(p.id, {
        status: available ? "Update available" : "Current",
        installed: status.currentVersion,
        running: status.currentVersion,
        lastChecked: Date.now(),
        available,
      });
      // For opted-in agents the delivery receipt owns the scheduling timestamp.
      if (!applyPolicy(row, state).enabled)
        await run(owner.policy.checkedOffer(p.id, row.evidence, available, saved?.evidence));
      return { ...row, program: { ...p, available } };
    } else if (p.id === "copilot" && p.canCheck) {
      // Managed Copilot's release is pinned by this build; inventory already compared it.
      next.delete(p.id);
      await run(owner.policy.checkedOffer(p.id, row.evidence, p.available, saved?.evidence));
    } else throw new Error("No update source");
    return row;
  }

  async function check(row: Installation, state: PolicySnapshot, manual: boolean) {
    const id = row.program.id;
    const active = pending.get(id);
    if (active) {
      await active;
      if (!manual) return cached(row);
    }
    if (pending.has(id)) throw new Error("Already checking");
    const result = probe(row, state, manual).finally(() => pending.delete(id));
    pending.set(id, result);
    return result;
  }

  async function checkOne(row: Installation, state: PolicySnapshot) {
    if (!owner.desktop.facts()?.online || !describe(row, state).canCheck)
      throw new Error("Check unavailable");
    const checked = await check(row, state, true);
    if (!checked.program.canCheck || checked.program.status === "Check unavailable")
      throw new Error("Check failed");
  }

  /** A user's own command asks no release source, so it stays ready without checks or a network. */
  async function ready(row: Installation, state: PolicySnapshot) {
    if (row.program.ownCommand) await check(row, state, false);
  }

  async function scanRow(row: Installation, state: PolicySnapshot, manual: boolean) {
    const { id } = row.program;
    if (!manual && (!state.policy.checks || !rowChecksEnabled(state, row)))
      return ready(row, state);
    if (!row.program.canCheck && !hasExternalSource(row.program)) return;
    const saved = state.items.get(id);
    if (row.target || (id === "copilot" && row.program.canCheck)) {
      const due = await schedule(owner.request, state.policy, saved?.checked ?? null);
      if (due.next_due_unix_seconds) next.set(id, due.next_due_unix_seconds * 1000);
      else next.delete(id);
      if (row.target) {
        if (!checksEnabled(state, id) || (!manual && !due.is_due)) return;
        if (manual && !checksEnabled(await run(owner.policy.read), id)) return;
        if (!manual && applyPolicy(row, state).enabled) {
          if (!(await allowed(owner, row, state))) return;
          const status = await remoteStatus(row, state, false);
          if (status?.phase === "connected") await enqueue(owner, row, state, false);
          return;
        }
        if (!manual) {
          const cooldown = await retries.pending(row);
          if (cooldown && cooldown.due > Date.now()) {
            next.set(id, cooldown.due);
            return;
          }
          if (!(await resourcesAllow(owner, state))) return;
        }
      }
      if (manual || due.is_due) row = await check(row, state, manual);
    } else if (id !== "desktop") row = await check(row, state, manual);
    if (manual) return;
    const p = applyPolicy(row, state);
    if (
      p.available &&
      !p.enabled &&
      p.available !== saved?.offered &&
      p.status !== "Release skipped" &&
      p.status !== "Check unavailable"
    ) {
      await run(
        owner.events.publish(
          notice(
            row,
            fingerprint("offer", id, row.evidence, p.available),
            "info",
            `${p.name} update available`,
            `Version ${p.available} is available. Open Maintenance for details.`,
          ),
        ),
      );
    }
    if (row.target || !p.canUpdate) return;
    if (await allowed(owner, row, state)) await enqueue(owner, row, state, false);
  }
  /** The installed version changed, so nothing learned about the old one may be shown. */
  const forget = (id: string) => {
    results.delete(id);
    next.delete(id);
  };
  /** Readies one row right after its command was saved, instead of at the next scan. */
  const look = (row: Installation, state: PolicySnapshot) => check(row, state, true);
  return { describe, look, ready, checkOne, scanDesktop, scanRow, remoteState, forget };
}
