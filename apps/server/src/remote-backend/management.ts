import * as Schema from "effect/Schema";
import {
  RemoteBackendManagementError,
  type RemoteBackendDetails,
  type RemoteBackendDetailsInput,
  type RemoteBackendDetailsResult,
  type RemoteBackendRunState,
  type RemoteBackendStopInput,
  type RemoteBackendStopResult,
} from "@bigbud/contracts/server/remoteBackendManagement.ts";
import type { RemoteBackendProfileRecord } from "../persistence/Services/RemoteBackendProfiles.ts";
import { parseSshExecutionTarget } from "../ssh/sshExecutionTarget.ts";
import type { DeploymentProfileStore, DeploymentRemoteRunner } from "./deployment.types.ts";

/**
 * Laptop-side management of deployed remote backends: read-only details (from the persisted
 * profile plus the last `backend status` check in this session) and an explicit stop. Every
 * host command runs through the runner's typed `backendControl` (production: one owner step);
 * remote output is parsed, never echoed to the renderer.
 *
 * @module management
 */

export interface RemoteBackendManagementDependencies {
  readonly store: Pick<DeploymentProfileStore, "list" | "get">;
  readonly run: DeploymentRemoteRunner;
  readonly now?: () => string;
}

interface Check {
  readonly runState: RemoteBackendRunState;
  readonly checkedAt: string;
  readonly checkMessage?: string;
}

/** The step script's "no backend service for this authority" exit. */
export const BACKEND_NOT_INSTALLED_EXIT = 69;

const STATES: Readonly<Record<string, RemoteBackendRunState>> = {
  Active: "running",
  Starting: "starting",
  Stopped: "stopped",
  Disabled: "stopped",
  NeedsRepair: "needs-repair",
  NotInstalled: "not-installed",
};

/** Native status prints `bigbud-backend-<authority>.service: <State>; crash-restarts=<n>`. */
export function parseBackendRunState(stdout: string, authorityId: string): RemoteBackendRunState {
  const prefix = `bigbud-backend-${authorityId}.service: `;
  const line = stdout.split("\n").find((entry) => entry.startsWith(prefix));
  const state = line?.slice(prefix.length).split(";")[0]?.trim();
  return (state && STATES[state]) || "unknown";
}

const failure = (code: RemoteBackendManagementError["code"], message: string) =>
  new RemoteBackendManagementError({ code, message });

function hostIdentity(record: RemoteBackendProfileRecord): RemoteBackendDetails["host"] {
  const target = parseSshExecutionTarget(record.executionTargetId);
  if (!target) return { host: record.label };
  return {
    host: target.host.slice(0, 255),
    ...(target.user ? { user: target.user.slice(0, 255) } : {}),
    ...(target.port && /^[0-9]{1,5}$/.test(target.port) ? { port: target.port } : {}),
  };
}

const checkFailureMessage = (error: unknown) => {
  const message = Schema.is(RemoteBackendManagementError)(error)
    ? error.message
    : (error as { _tag?: unknown; message?: unknown } | null)?._tag ===
          "RemoteBackendDeploymentError" &&
        typeof (error as { message?: unknown }).message === "string"
      ? (error as { message: string }).message
      : "The host could not be checked.";
  return message.slice(0, 512);
};

export function makeRemoteBackendManagement(deps: RemoteBackendManagementDependencies) {
  const now = deps.now ?? (() => new Date().toISOString());
  const checks = new Map<string, Check>();
  /** One host operation per profile at a time: a status check never races a stop. */
  const running = new Map<string, Promise<unknown>>();

  const control = (
    record: RemoteBackendProfileRecord,
    action: "status" | "stop",
    signal: AbortSignal,
  ) => {
    const backendControl = deps.run.backendControl;
    if (!backendControl)
      throw failure("unavailable", "Backend control is unavailable in this configuration.");
    return backendControl(
      { executionTargetId: record.executionTargetId, authorityId: record.authorityId, action },
      signal,
    );
  };

  const exclusive = <A>(profileId: string, operation: () => Promise<A>): Promise<A> => {
    if (running.has(profileId))
      return Promise.reject(failure("busy", "This backend is already being checked or stopped."));
    const promise = operation();
    running.set(profileId, promise);
    void promise
      .catch(() => {})
      .finally(() => {
        if (running.get(profileId) === promise) running.delete(profileId);
      });
    return promise;
  };

  async function check(record: RemoteBackendProfileRecord, signal: AbortSignal): Promise<Check> {
    let next: Check;
    try {
      const result = await control(record, "status", signal);
      next =
        result.code === BACKEND_NOT_INSTALLED_EXIT
          ? { runState: "not-installed", checkedAt: now() }
          : result.code === 0
            ? {
                runState: parseBackendRunState(result.stdout, record.authorityId),
                checkedAt: now(),
              }
            : {
                runState: "unknown",
                checkedAt: now(),
                checkMessage: "The host's backend status could not be read.",
              };
    } catch (error) {
      signal.throwIfAborted();
      next = { runState: "unknown", checkedAt: now(), checkMessage: checkFailureMessage(error) };
    }
    checks.set(record.profileId, next);
    return next;
  }

  const view = (record: RemoteBackendProfileRecord): RemoteBackendDetails => {
    const known = checks.get(record.profileId);
    return {
      profileId: record.profileId,
      label: record.label,
      executionTargetId: record.executionTargetId,
      host: hostIdentity(record),
      version: record.graphVersion.slice(0, 128),
      bootEnabled: record.bootEnabled,
      installedAt: record.createdAt.slice(0, 64),
      runState: known?.runState ?? "unknown",
      ...(known ? { checkedAt: known.checkedAt } : {}),
      ...(known?.checkMessage ? { checkMessage: known.checkMessage } : {}),
    };
  };

  const list = () =>
    deps.store.list().then(
      (records) => records.slice(0, 64),
      () => {
        throw failure("unavailable", "The remote backend profile directory is unavailable.");
      },
    );

  const find = async (profileId: string) => {
    const record = await deps.store.get(profileId).catch(() => {
      throw failure("unavailable", "The remote backend profile directory is unavailable.");
    });
    if (!record) throw failure("not-found", "No deployed remote backend has this profile.");
    return record;
  };

  return {
    async getRemoteBackendDetails(
      input: RemoteBackendDetailsInput,
      signal: AbortSignal,
    ): Promise<RemoteBackendDetailsResult> {
      const records = await list();
      if (input.refresh) {
        const selected = input.profileId
          ? records.filter((record) => record.profileId === input.profileId)
          : records;
        if (input.profileId && selected.length === 0)
          throw failure("not-found", "No deployed remote backend has this profile.");
        // Sequential: each check is one SSH owner step; parallel checks could hit owner quotas.
        for (const record of selected) {
          signal.throwIfAborted();
          const pending = running.get(record.profileId);
          if (pending) await pending.catch(() => {});
          else await exclusive(record.profileId, () => check(record, signal));
        }
      }
      return { backends: records.map(view) };
    },

    async stopRemoteBackend(
      input: RemoteBackendStopInput,
      signal: AbortSignal,
    ): Promise<RemoteBackendStopResult> {
      const record = await find(input.profileId);
      return exclusive(record.profileId, async () => {
        const result = await control(record, "stop", signal);
        if (result.code === BACKEND_NOT_INSTALLED_EXIT) {
          checks.set(record.profileId, { runState: "not-installed", checkedAt: now() });
          throw failure("not-installed", "This backend is no longer installed on the host.");
        }
        if (result.code !== 0)
          throw failure(
            "failed",
            "The backend did not stop. Check `bigbud backend status` on the host, then retry.",
          );
        const after = await check(record, signal);
        return { profileId: record.profileId, runState: after.runState };
      });
    },
  };
}
export type RemoteBackendManagement = ReturnType<typeof makeRemoteBackendManagement>;
