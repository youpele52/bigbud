import { routeProductionRemoteAgentProxy } from "./remoteAgentConnection.owner.production.ts";
import { runRemoteAgentControlOp } from "./remoteAgentControl.ops.ts";
import {
  buildRemoteAgentCandidateExitWaitCommand,
  buildRemoteAgentCandidateStartupWaitCommand,
  launchAttemptId,
} from "./remoteAgentUpdate.prepare.scripts.ts";
export { buildRemoteAgentCandidateExitWaitCommand, buildRemoteAgentCandidateStartupWaitCommand };
import { RemoteAgentConnection, RemoteAgentConnectionError } from "./remoteAgentConnection.ts";
import {
  RemoteAgentAdmissionError,
  nextRemoteAgentRegistryRevision,
} from "./remoteAgentAdmission.types.ts";
import { RemoteAgentStageDefinitiveError } from "./remoteAgentInstall.stage.ts";
import { markRemoteAgentUpdate } from "./remoteAgentUpdate.state.ts";
import { verifyRemoteAgentRuntimeHealth } from "./remoteAgentRuntime.health.ts";
import { remoteAgentBuildId, type RemoteAgentRuntime } from "./remoteAgentRuntime.ts";
import type { RemoteAgentControl } from "./remoteAgentControl.ts";
import type { RemoteAgentInstallSource } from "./remoteAgentInstallManager.ts";
import type { RemoteAgentArtifact } from "./remoteAgentArtifact.ts";
import { readyRemoteAgentSelection } from "./remoteAgentAdmission.selection.ts";

export class RemoteAgentUpdateDefinitiveError extends Error {
  readonly _tag = "RemoteAgentUpdateDefinitiveError";
}

export class RemoteAgentUpdateUncertainError extends Error {
  readonly _tag = "RemoteAgentUpdateUncertainError";
}

export class RemoteAgentUpdatePolicyDeniedError extends Error {
  readonly _tag = "RemoteAgentUpdatePolicyDeniedError";
}

/** A finite account-service start operation; never the supervisor process owner itself. */
export type RemoteAgentCandidateLauncher = (
  runtime: RemoteAgentRuntime,
  attemptId: string,
) => Promise<string>;

export interface RemoteAgentPreparationResult {
  readonly status: "ready-for-reconnect";
  readonly requestId: string;
  readonly buildId: string;
  readonly identity: RemoteAgentArtifact;
  readonly epoch: string;
}

function buildIdForArtifact(artifact: RemoteAgentArtifact): string {
  return `${artifact.version}:${artifact.sha256}:${artifact.targetTriple}`;
}

function hasValidLaunchAttemptId(value: string | undefined): value is string {
  return value !== undefined && /^[a-zA-Z0-9-]{1,64}$/.test(value);
}

function candidateRuntime(
  state: Awaited<ReturnType<RemoteAgentControl["registry"]["read"]>>,
  buildId: string,
): RemoteAgentRuntime {
  const build = state.builds.find((entry) => entry.id === buildId);
  if (!build) throw new RemoteAgentUpdateUncertainError("Candidate registry identity is missing.");
  if (build.binary !== "present") {
    throw new RemoteAgentUpdateUncertainError("Candidate bytes are not durably present.");
  }
  if (build.health === "quarantined") {
    throw new RemoteAgentUpdateDefinitiveError("Candidate is quarantined and cannot be reused.");
  }
  return build.runtime;
}

async function ensureCandidateLaunch(input: {
  readonly control: RemoteAgentControl;
  readonly runtime: RemoteAgentRuntime;
  readonly launch?: RemoteAgentCandidateLauncher;
  readonly authorizeEffects?: () => Promise<boolean>;
}): Promise<void> {
  if (input.authorizeEffects && !(await input.authorizeEffects()))
    throw new RemoteAgentUpdatePolicyDeniedError("Scheduled candidate permission was revoked.");
  let state = await input.control.registry.read();
  let launch = state.launches.find((entry) => entry.buildId === remoteAgentBuildId(input.runtime));
  if (launch?.phase === "ready") return;
  if (launch?.phase === "proven-dead") {
    throw new RemoteAgentUpdateUncertainError("Candidate supervisor is no longer running.");
  }

  let ownsReservation = false;
  if (launch?.phase === "spawn-uncertain" && !hasValidLaunchAttemptId(launch.attemptId)) {
    if (input.authorizeEffects && !(await input.authorizeEffects()))
      throw new RemoteAgentUpdatePolicyDeniedError("Scheduled candidate permission was revoked.");
    // Older coordinators used the full artifact request ID here. It can exceed
    // the launch command's 64-character identity bound, and the command fails
    // before SSH dispatch. Repair that durable reservation before retrying it.
    state = await input.control.registry.update((current) => {
      const existing = current.launches.find(
        (entry) => entry.buildId === remoteAgentBuildId(input.runtime),
      );
      if (!existing || existing.phase !== "spawn-uncertain") return current;
      ownsReservation = true;
      return nextRemoteAgentRegistryRevision(current, {
        launches: current.launches.map((entry) =>
          entry.buildId === remoteAgentBuildId(input.runtime)
            ? { ...entry, attemptId: launchAttemptId(input.runtime) }
            : entry,
        ),
      });
    });
    launch = state.launches.find((entry) => entry.buildId === remoteAgentBuildId(input.runtime));
  }
  if (input.authorizeEffects && !(await input.authorizeEffects()))
    throw new RemoteAgentUpdatePolicyDeniedError("Scheduled candidate permission was revoked.");
  state = await input.control.registry.update((current) => {
    const existing = current.launches.find(
      (entry) => entry.buildId === remoteAgentBuildId(input.runtime),
    );
    if (existing) return current;
    ownsReservation = true;
    return nextRemoteAgentRegistryRevision(current, {
      launches: [
        ...current.launches,
        {
          id: input.runtime.generation,
          attemptId: launchAttemptId(input.runtime),
          buildId: remoteAgentBuildId(input.runtime),
          phase: "spawn-uncertain" as const,
          epoch: "",
        },
      ],
    });
  });
  launch = state.launches.find((entry) => entry.buildId === remoteAgentBuildId(input.runtime));
  if (!launch)
    throw new RemoteAgentUpdateUncertainError("Candidate launch reservation is missing.");
  if (ownsReservation) {
    if (input.authorizeEffects && !(await input.authorizeEffects()))
      throw new RemoteAgentUpdatePolicyDeniedError("Scheduled candidate permission was revoked.");
    let output: string;
    try {
      const attemptId = launch.attemptId ?? launchAttemptId(input.runtime);
      output = (
        await (input.launch
          ? input.launch(input.runtime, attemptId)
          : runRemoteAgentControlOp(input.control, {
              kind: "isolatedLaunch",
              runtime: input.runtime,
              attemptId,
            }))
      ).trim();
    } catch (cause) {
      throw new RemoteAgentUpdateUncertainError(
        `Candidate launch could not be confirmed (${cause instanceof Error ? cause.message : String(cause)}).`,
        { cause },
      );
    }
    if (output !== "launch-reserved" && output !== "launch-uncertain") {
      throw new RemoteAgentUpdateUncertainError("Candidate launch reservation is uncertain.");
    }
  }
  if (input.authorizeEffects && !(await input.authorizeEffects()))
    throw new RemoteAgentUpdatePolicyDeniedError("Scheduled candidate permission was revoked.");
  let startup: string;
  try {
    startup = (
      await runRemoteAgentControlOp(input.control, {
        kind: "supervisorObserve",
        mode: "candidateStartup",
        runtime: input.runtime,
        attemptId: launch.attemptId ?? launchAttemptId(input.runtime),
      })
    ).trim();
  } catch (cause) {
    throw new RemoteAgentUpdateUncertainError(
      `Candidate startup could not be verified (${cause instanceof Error ? cause.message : String(cause)}).`,
      { cause },
    );
  }
  if (startup === "ready") return;
  if (startup.startsWith("startup-exit:")) {
    throw new RemoteAgentUpdateDefinitiveError("Candidate supervisor exited before readiness.");
  }
  throw new RemoteAgentUpdateUncertainError("Candidate supervisor did not establish readiness.");
}

async function markChecking(input: {
  readonly control: RemoteAgentControl;
  readonly requestId: string;
  readonly buildId: string;
  readonly artifact: Pick<
    RemoteAgentRuntime,
    "version" | "sha256" | "buildDigest" | "targetTriple"
  >;
}): Promise<void> {
  const state = await input.control.registry.read();
  const predecessor = state.current ?? state.predecessor ?? undefined;
  await input.control.registry.update((current) =>
    markRemoteAgentUpdate(current, {
      requestId: input.requestId,
      buildId: input.buildId,
      phase: "checking",
      identity: {
        version: input.artifact.version,
        sha256: input.artifact.sha256,
        buildDigest: input.artifact.buildDigest,
        targetTriple: input.artifact.targetTriple,
      },
      ...(predecessor ? { predecessorBuildId: predecessor } : {}),
    }),
  );
}

export function isDefinitiveRemoteAgentUpdateFailure(cause: unknown): boolean {
  return (
    cause instanceof RemoteAgentUpdateDefinitiveError ||
    cause instanceof RemoteAgentStageDefinitiveError ||
    (cause instanceof RemoteAgentAdmissionError && cause.buildFailure) ||
    (cause instanceof RemoteAgentConnectionError &&
      ["UNSUPPORTED_PROTOCOL_MAJOR", "IDENTITY_MISMATCH"].includes(cause.code ?? ""))
  );
}

export async function prepareRemoteAgentCandidate(input: {
  readonly target: string;
  readonly requestId: string;
  readonly artifact: RemoteAgentArtifact;
  readonly source: RemoteAgentInstallSource;
  readonly control: RemoteAgentControl;
  readonly launch?: RemoteAgentCandidateLauncher;
  readonly install: (input: {
    readonly executionTargetId: string;
    readonly source: RemoteAgentInstallSource;
    readonly signal?: AbortSignal;
  }) => Promise<{ readonly artifact: RemoteAgentArtifact }>;
  readonly connect?: (
    target: string,
    runtime: RemoteAgentRuntime,
  ) => RemoteAgentConnection | Promise<RemoteAgentConnection>;
  readonly signal?: AbortSignal;
  readonly authorizeEffects?: () => Promise<boolean>;
}): Promise<RemoteAgentPreparationResult> {
  let state = await input.control.registry.read();
  let buildId = buildIdForArtifact(input.artifact);
  let build = state.builds.find((entry) => entry.id === buildId);
  if (build?.binary === "deleting") {
    throw new RemoteAgentUpdateUncertainError("Candidate retirement is still in progress.");
  }
  const priorUpdate = state.updates.find((entry) => entry.requestId === input.requestId);
  const ready = readyRemoteAgentSelection(state, buildId);
  if (
    priorUpdate?.phase === "ready-for-reconnect" &&
    build?.authenticated &&
    ready &&
    ready.epoch === priorUpdate.epoch
  ) {
    return {
      status: "ready-for-reconnect",
      requestId: input.requestId,
      buildId,
      identity: input.artifact,
      epoch: ready.epoch,
    };
  }

  if (
    !build ||
    build.binary !== "present" ||
    build.health === "quarantined" ||
    (!build.authenticated && !input.source.allowUntrustedDevelopmentArtifact)
  ) {
    if (input.authorizeEffects && !(await input.authorizeEffects()))
      throw new RemoteAgentUpdatePolicyDeniedError("Scheduled candidate permission was revoked.");
    const result = await input.install({
      executionTargetId: input.target,
      source: input.source,
      ...(input.signal ? { signal: input.signal } : {}),
    });
    buildId = buildIdForArtifact(result.artifact);
    state = await input.control.registry.read();
    build = state.builds.find((entry) => entry.id === buildId);
  }
  if (!build) throw new RemoteAgentUpdateUncertainError("Installed candidate was not published.");
  if (input.authorizeEffects && !(await input.authorizeEffects()))
    throw new RemoteAgentUpdatePolicyDeniedError("Scheduled candidate permission was revoked.");
  const epoch = await prepareStagedRemoteAgentCandidate({
    target: input.target,
    requestId: input.requestId,
    buildId,
    control: input.control,
    ...(input.launch ? { launch: input.launch } : {}),
    ...(input.connect ? { connect: input.connect } : {}),
    ...(input.authorizeEffects ? { authorizeEffects: input.authorizeEffects } : {}),
  });
  return {
    status: "ready-for-reconnect",
    requestId: input.requestId,
    buildId,
    identity: input.artifact,
    epoch,
  };
}

/** Prepare already verified bytes without downloading or selecting another build. */
export async function prepareStagedRemoteAgentCandidate(input: {
  readonly target: string;
  readonly requestId: string;
  readonly buildId: string;
  readonly control: RemoteAgentControl;
  readonly authorizeEffects?: () => Promise<boolean>;
  readonly launch?: RemoteAgentCandidateLauncher;
  readonly connect?: (
    target: string,
    runtime: RemoteAgentRuntime,
  ) => RemoteAgentConnection | Promise<RemoteAgentConnection>;
}): Promise<string> {
  if (input.authorizeEffects && !(await input.authorizeEffects()))
    throw new RemoteAgentUpdatePolicyDeniedError("Scheduled candidate permission was revoked.");
  const runtime = candidateRuntime(await input.control.registry.read(), input.buildId);
  const buildId = input.buildId;
  if (input.authorizeEffects && !(await input.authorizeEffects()))
    throw new RemoteAgentUpdatePolicyDeniedError("Scheduled candidate permission was revoked.");
  await markChecking({
    control: input.control,
    requestId: input.requestId,
    buildId,
    artifact: runtime,
  });
  await ensureCandidateLaunch({
    control: input.control,
    runtime,
    ...(input.launch ? { launch: input.launch } : {}),
    ...(input.authorizeEffects ? { authorizeEffects: input.authorizeEffects } : {}),
  });
  if (input.authorizeEffects && !(await input.authorizeEffects()))
    throw new RemoteAgentUpdatePolicyDeniedError("Scheduled candidate permission was revoked.");
  const epoch = await verifyRemoteAgentRuntimeHealth({
    target: input.target,
    runtime,
    connect:
      input.connect ??
      ((target, candidate) =>
        RemoteAgentConnection.ssh(
          // U25: under production activation the owner proxies this pinned candidate.
          routeProductionRemoteAgentProxy({
            executionTargetId: target,
            runtime: candidate,
            binaryPath: candidate.binaryPath,
          }),
        )),
  });
  if (input.authorizeEffects && !(await input.authorizeEffects()))
    throw new RemoteAgentUpdatePolicyDeniedError("Scheduled candidate permission was revoked.");
  await input.control.registry.update((current) => {
    const launch = current.launches.find((entry) => entry.buildId === buildId);
    if (!launch || launch.phase === "proven-dead")
      throw new RemoteAgentUpdateUncertainError("Candidate launch changed during health checking.");
    return markRemoteAgentUpdate(
      {
        ...current,
        launches: current.launches.map((entry) =>
          entry.buildId === buildId ? { ...entry, phase: "ready" as const, epoch } : entry,
        ),
      },
      {
        requestId: input.requestId,
        buildId,
        phase: "ready-for-reconnect",
        outcome: "ready",
        epoch,
        identity: {
          version: runtime.version,
          sha256: runtime.sha256,
          buildDigest: runtime.buildDigest,
          targetTriple: runtime.targetTriple,
        },
      },
    );
  });
  return epoch;
}
