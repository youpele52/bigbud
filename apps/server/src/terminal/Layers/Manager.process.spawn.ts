import * as Effect from "effect/Effect";
import { homedir } from "node:os";
import type {
  ShellLaunchIdentity,
  TerminalShellProfile,
} from "@bigbud/contracts/workspace/terminalShell.ts";
import type { TerminalTransportOutcome } from "@bigbud/contracts/workspace/terminal.ts";
import { isWslTerminalTargetId } from "@bigbud/shared/terminalExecutionTarget";
import { isLocalExecutionTarget } from "../../executionTargets.ts";
import {
  isDirectSshExecutionTarget,
  isRemoteAgentExecutionTarget,
} from "../../remote-agent/remoteAgentTransport.ts";
import { installedRemoteAgentStartupRefusal } from "../../remote-agent/remoteAgentInstalledStartup.state.ts";
import { getConfiguredRemoteAgentComposition } from "../../remote-agent/remoteAgentDefault.ts";
import { resolveExistingManagedRemoteAgentBinding } from "../../remote-agent/remoteAgentAdmission.existing.ts";
import { RemoteAgentConnectionError } from "../../remote-agent/remoteAgentConnection.ts";
import {
  RemoteAgentCapabilityError,
  REMOTE_SERVICE_RESTARTED,
} from "../../remote-agent/remoteAgentConnectionPool.errors.ts";
import {
  REMOTE_AGENT_RETRY_FAILURE_MESSAGES,
  remoteAgentRetryFailureCategory,
} from "../../remote-agent/remoteAgentAdmission.retryFailure.ts";
import { withSshExecutionTransport } from "../../ssh/sshExecutionTarget.ts";
import { PtySpawnError, type PtyProcess, type PtySpawnHostLifecycle } from "../Services/PTY";
import type { ProcessLifecycleContext } from "./Manager.process-lifecycle";
import { powershellIntegrationArgs } from "../shellIntegration/shellIntegration.powershell.ts";
import {
  formatShellCandidate,
  isRetryableShellSpawnError,
  type ShellCandidate,
} from "./Manager.shell";
import type { TerminalSessionState } from "./Manager.types";
import { LOCAL_SHELL_HOST, shellKind } from "./ShellProfiles.identity";

import { spawnDirectShellProfile } from "./Manager.shell.direct";
import { spawnTerminalPty } from "./Manager.shell.direct.host";
import type { RemoteAgentShellLaunch } from "../../remote-agent/remoteAgentShellLaunch.ts";

type LaunchCandidate = ShellCandidate & {
  identity?: ShellLaunchIdentity;
  platform?: TerminalShellProfile["platform"];
  shellLaunch?: RemoteAgentShellLaunch;
};

interface EffectiveSpawnRoute {
  readonly executionTargetId: string;
  readonly terminalTransportAttempt?: TerminalSessionState["terminalTransportAttempt"];
}

export function trySpawnWith(
  ctx: ProcessLifecycleContext,
  session: TerminalSessionState,
  shellCandidates: ReadonlyArray<LaunchCandidate>,
  spawnEnv: NodeJS.ProcessEnv,
  hostLifecycle: PtySpawnHostLifecycle | undefined = undefined,
  replaceTerminalOwner = false,
  index = 0,
  lastError: PtySpawnError | null = null,
  effectiveRoute?: EffectiveSpawnRoute,
): Effect.Effect<
  {
    process: PtyProcess;
    shellLabel: string;
    dropPathMode: TerminalSessionState["dropPathMode"];
    identity: ShellLaunchIdentity | undefined;
  },
  PtySpawnError
> {
  return Effect.gen(function* () {
    if (index >= shellCandidates.length) {
      const detail = lastError?.message ?? "Failed to spawn PTY process";
      const tried =
        shellCandidates.length > 0
          ? ` Tried shells: ${shellCandidates.map((c) => formatShellCandidate(c)).join(", ")}.`
          : "";
      return yield* new PtySpawnError({
        adapter: "terminal-manager",
        message: `${detail}.${tried}`.trim(),
        ...(lastError ? { cause: lastError } : {}),
      });
    }
    const candidate = shellCandidates[index];
    if (!candidate) {
      return yield* (
        lastError ??
          new PtySpawnError({
            adapter: "terminal-manager",
            message: "No shell candidate available for PTY spawn.",
          })
      );
    }
    const route = effectiveRoute ?? (yield* selectEffectiveSpawnRoute(session, candidate));
    const spawnSession =
      route.executionTargetId === session.executionTargetId
        ? session
        : { ...session, executionTargetId: route.executionTargetId };
    const attempt = yield* Effect.result(
      // Suspended so an adapter that throws before returning an Effect is caught too.
      Effect.suspend(() =>
        candidate.identity && candidate.identity.host.kind !== "local"
          ? spawnDirectShellProfile(
              ctx.ptyAdapter,
              ctx.directShellOwners,
              session,
              {
                shell: candidate.shell,
                args: candidate.args ?? [],
                platform: candidate.platform ?? "other",
                dropPathMode: candidate.dropPathMode,
                identity: candidate.identity,
              },
              spawnEnv,
            )
          : spawnTerminalPty(ctx, spawnSession, {
              ownerKey: JSON.stringify([session.threadId, session.terminalId]),
              recoverOnly: session.remoteOwnerRecoveryRequired === true,
              replaceTerminalOwner,
              expectedRemoteResourceId: session.expectedRemoteResourceId,
              ...(route.terminalTransportAttempt &&
              isDirectSshExecutionTarget(route.executionTargetId)
                ? { terminalTransportAttempt: route.terminalTransportAttempt }
                : {}),
              ...(session.terminalReplacement
                ? { terminalReplacement: session.terminalReplacement }
                : {}),
              ...(candidate.shellLaunch ? { shellLaunch: candidate.shellLaunch } : {}),
              ...(candidate.identity ? { shellProfile: candidate.identity } : {}),
              shell: candidate.shell,
              ...launchArgs(candidate, spawnEnv),
              cwd: isLocalExecutionTarget(route.executionTargetId) ? session.cwd : homedir(),
              cols: session.cols,
              rows: session.rows,
              env: spawnEnv,
              executionTargetId: route.executionTargetId,
              ...(hostLifecycle ? { hostLifecycle } : {}),
              ...(isLocalExecutionTarget(route.executionTargetId) ||
              isWslTerminalTargetId(route.executionTargetId)
                ? {}
                : remoteSpawnFields(ctx, session.cwd)),
            }),
      ).pipe(
        Effect.catchDefect((defect) =>
          Effect.fail(
            new PtySpawnError({
              adapter: "terminal-manager",
              message: `PTY adapter failed unexpectedly: ${defect instanceof Error ? defect.message : String(defect)}`,
              cause: defect,
            }),
          ),
        ),
      ),
    );
    if (attempt._tag === "Success") {
      session.transportOutcome = successfulTransportOutcome(session, attempt.success, route);
      return {
        process: attempt.success,
        shellLabel: formatShellCandidate(candidate),
        dropPathMode: candidate.dropPathMode,
        identity:
          attempt.success.pidDomain !== "remote" &&
          isLocalExecutionTarget(session.executionTargetId) &&
          candidate.dropPathMode !== "wsl"
            ? (candidate.identity ?? {
                host: LOCAL_SHELL_HOST,
                selection: { kind: "legacy-auto" },
                profileId: null,
                kind: shellKind(candidate.shell, process.platform),
                integration: { status: "unknown" },
              })
            : undefined,
      };
    }
    const spawnError = attempt.failure;
    // Explicit profiles never enter a fallback chain, even for ENOENT.
    if (candidate.identity || candidate.shellLaunch || !isRetryableShellSpawnError(spawnError))
      return yield* spawnError;
    return yield* trySpawnWith(
      ctx,
      session,
      shellCandidates,
      spawnEnv,
      hostLifecycle,
      replaceTerminalOwner,
      index + 1,
      spawnError,
      route,
    );
  });
}

function agentOnlyPreflightFailure(cause: unknown): boolean {
  if (cause instanceof RemoteAgentCapabilityError) return true;
  if (!(cause instanceof RemoteAgentConnectionError)) return false;
  return (
    cause.message === REMOTE_SERVICE_RESTARTED ||
    cause.code === "IDENTITY_MISMATCH" ||
    cause.code === "UNSUPPORTED_PROTOCOL_MAJOR" ||
    cause.code === "INVALID_LIMITS"
  );
}

function preflightFailure(cause: unknown): PtySpawnError {
  const category = remoteAgentRetryFailureCategory(cause);
  return new PtySpawnError({
    adapter: "remote-agent-preflight",
    message: REMOTE_AGENT_RETRY_FAILURE_MESSAGES[category],
  });
}

function selectEffectiveSpawnRoute(
  session: TerminalSessionState,
  candidate: LaunchCandidate,
): Effect.Effect<EffectiveSpawnRoute, PtySpawnError> {
  const configuredTarget = session.executionTargetId;
  if (
    !isRemoteAgentExecutionTarget(configuredTarget) ||
    session.remoteOwnerRecoveryRequired === true ||
    candidate.identity !== undefined ||
    candidate.shellLaunch !== undefined
  )
    return Effect.succeed({
      executionTargetId: configuredTarget,
      ...(isDirectSshExecutionTarget(configuredTarget) && session.terminalTransportAttempt
        ? { terminalTransportAttempt: session.terminalTransportAttempt }
        : {}),
    });

  const directTarget = withSshExecutionTransport(configuredTarget, "direct-ssh");
  if (!directTarget)
    return Effect.fail(
      new PtySpawnError({
        adapter: "remote-agent-preflight",
        message: REMOTE_AGENT_RETRY_FAILURE_MESSAGES["agent-unavailable"],
      }),
    );

  return Effect.tryPromise({
    try: async () => {
      const composition = getConfiguredRemoteAgentComposition(configuredTarget);
      // Custom/unmanaged transports retain their established route; they are not eligible for
      // an existing-runtime-only preflight or an automatic transport switch.
      if (!composition && !installedRemoteAgentStartupRefusal(configuredTarget)) {
        return {
          executionTargetId: directTarget,
          terminalTransportAttempt: {
            attemptedAgent: true,
            failureCategory: "agent-unavailable" as const,
          },
        };
      }
      if (!composition?.managed) return { executionTargetId: configuredTarget };
      const binding = await resolveExistingManagedRemoteAgentBinding(configuredTarget);
      if (!binding)
        return {
          executionTargetId: directTarget,
          terminalTransportAttempt: {
            attemptedAgent: true,
            failureCategory: "agent-unavailable" as const,
          },
        };
      try {
        await composition.pool.getBound(configuredTarget, binding, ["terminal.pty"]);
        return { executionTargetId: configuredTarget };
      } catch (cause) {
        const category = remoteAgentRetryFailureCategory(cause);
        if (category !== "agent-unavailable" || !agentOnlyPreflightFailure(cause)) throw cause;
        return {
          executionTargetId: directTarget,
          terminalTransportAttempt: {
            attemptedAgent: true,
            failureCategory: category,
          },
        };
      }
    },
    catch: preflightFailure,
  });
}

export function successfulTransportOutcome(
  session: TerminalSessionState,
  process: PtyProcess,
  route?: EffectiveSpawnRoute,
): TerminalTransportOutcome | undefined {
  if (process.transportOutcome) return process.transportOutcome;
  const executionTargetId = route?.executionTargetId ?? session.executionTargetId;
  const attempt = route?.terminalTransportAttempt ?? session.terminalTransportAttempt;
  if (isDirectSshExecutionTarget(executionTargetId)) {
    const attemptedAgent = attempt?.attemptedAgent === true;
    return {
      actualTransport: "direct-ssh",
      attemptedAgent,
      ...(attemptedAgent && attempt.failureCategory
        ? { failureCategory: attempt.failureCategory }
        : {}),
    };
  }
  if (isRemoteAgentExecutionTarget(executionTargetId))
    return { actualTransport: "agent", attemptedAgent: true };
  return undefined;
}

/**
 * Remote panes carry their workspace cwd, the hook integration when hooks are on and the
 * prompt-marker scripts when suggestions are on. The create sends one of them per host: hooks
 * (which include the markers) to hosts that run them, otherwise the markers alone.
 */
function remoteSpawnFields(ctx: ProcessLifecycleContext, remoteCwd: string) {
  const agentHookFiles = ctx.remoteAgentHookFiles?.();
  const shellIntegrationFiles = ctx.remoteShellIntegrationFiles?.();
  return {
    remoteCwd,
    ...(agentHookFiles ? { agentHookFiles } : {}),
    ...(shellIntegrationFiles ? { shellIntegrationFiles } : {}),
  };
}

/** Default Windows PowerShell launches load the hook integration; nothing else changes. */
function launchArgs(candidate: LaunchCandidate, env: NodeJS.ProcessEnv) {
  const args =
    process.platform === "win32"
      ? (powershellIntegrationArgs(
          candidate.shell,
          candidate.args,
          env.BIGBUD_POWERSHELL_INTEGRATION,
        ) ?? candidate.args)
      : candidate.args;
  return args ? { args: [...args] } : {};
}
