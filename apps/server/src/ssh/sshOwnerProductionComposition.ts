import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { LEGACY_RETIREMENT_PROFILE_SCOPE } from "../persistence/Layers/LegacyRetirement.ts";
import { BackendInstance } from "../startup/backendInstance.ts";
import { ServerConfig, type ServerConfigShape } from "../startup/config.ts";
import {
  resolveSshOwnerArtifact,
  type SshOwnerArtifact,
  type SshOwnerProfile,
} from "./sshOwnerProductionArtifact.ts";
import type {
  SshOwnerBootOutcome,
  SshOwnerBootStep,
  SshOwnerProductionOwner,
} from "./sshOwnerProductionBoot.ts";
import {
  resetSshOwnerStartupGateForTest,
  runSshOwnerProductionStartup,
} from "./sshOwnerProductionStartup.ts";
import { resolveProductionTargetDescriptor } from "./sshOwnerProductionTargets.ts";
import { registerTrustedSshTargetLoader } from "./sshTrustedTargets.ts";
import { reportSshOwnerDiagnostic, setSshOwnerDiagnosticSink } from "./sshOwnerDiagnostics.ts";
import { makeSshOwnerRespawn } from "./sshOwnerProductionRespawn.ts";
import { tagDescriptorRuntimeId } from "./sshConnectionStates.ts";
import {
  markSshTargetsReconnectingAfterOwnerLoss,
  reprobeSshTargetsOnOwner,
} from "./sshConnectionStates.owner.ts";
import {
  noteSshOwnerProductionLost,
  registerSshOwnerProductionOwner,
  resetSshOwnerProductionOwnerForTest,
} from "./sshOwnerProductionRegistry.ts";
import {
  startProductionOwnerForBoot,
  type SshOwnerProductionHandle,
} from "./sshOwnerProductionClient.ts";
import type { SshOwnerProductionProfile } from "./sshOwnerProductionClient.launch.ts";
import { toSshOwnerUnavailable } from "./sshOwnerProductionClient.errors.ts";
import {
  deriveSshOwnerProfileBinding,
  SshOwnerProfileError,
  type SshOwnerProfileBinding,
} from "./sshOwnerProductionProfile.ts";
import { SshOwnerUnavailableError, type LegacyEntryFencedError } from "./sshOwnerStartupRefusal.ts";
import type { TrustedStandaloneSshOwnerManifestEntry } from "./sshOwnerExecutable.ts";

/**
 * Production SSH-owner composition (W3.7, activated unconditionally at W7). SSH
 * runs only through the Rust owner in every build and profile; there is no
 * selector, no environment override and no TypeScript SSH fallback.
 *
 * The caller supplies the trusted endpoint facts (`ownerProfile`) for the
 * active profile; the profile **binding** itself is always derived from
 * `config.stateDir` and the resolved artifact profile and can never be
 * overridden by the caller or the environment.
 *
 * The boot order is already the designed one: lock → retirement marker →
 * owner attach → hydration → admission. Any failure keeps SSH admission
 * closed with a typed reason while local features keep working.
 *
 * @module sshOwnerProductionComposition
 */

/**
 * Explicit restart request to drain the identified legacy panes of a fenced
 * startup (W3.6); the "Drain identified panes" UI action is the primary path.
 */
export const SSH_OWNER_DRAIN_IDENTIFIED_ENV = "BIGBUD_SSH_OWNER_DRAIN_IDENTIFIED";

export type SshOwnerProductionConfiguration =
  | { readonly kind: "inactive" }
  | { readonly kind: "unavailable"; readonly error: SshOwnerUnavailableError }
  | { readonly kind: "configured"; readonly artifact: SshOwnerArtifact };

export type SshOwnerAdmission =
  | { readonly kind: "inactive" }
  | {
      readonly kind: "open";
      readonly profile: SshOwnerProfile;
      readonly artifactPath: string;
    }
  | {
      readonly kind: "closed";
      readonly step: SshOwnerBootStep | "configuration";
      readonly error: LegacyEntryFencedError | SshOwnerUnavailableError;
    };

export interface ConfigureSshOwnerOptions {
  readonly environment?: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
  readonly arch?: string;
  readonly trustedManifestEntry?: TrustedStandaloneSshOwnerManifestEntry;
  /**
   * Trusted endpoint facts for the native owner client. The profile binding is
   * always derived from `config.stateDir` and the resolved artifact profile; a
   * caller can never supply or override it.
   */
  readonly ownerProfile?: SshOwnerProductionProfile;
  /** Test-only artifact override; production always resolves and verifies. */
  readonly artifactOverride?: SshOwnerArtifact;
}

interface LaunchProfile {
  readonly endpoint?: SshOwnerProductionProfile;
  readonly binding: SshOwnerProfileBinding;
}

let configuration: SshOwnerProductionConfiguration = { kind: "inactive" };
let admission: SshOwnerAdmission = { kind: "inactive" };
let launchProfile: LaunchProfile | undefined;

export const readSshOwnerProductionConfiguration = () => configuration;
export const readSshOwnerAdmission = () => admission;

/** Test-only reset; production code never clears a live admission. */
export function resetSshOwnerProductionStateForTest(): void {
  configuration = { kind: "inactive" };
  admission = { kind: "inactive" };
  launchProfile = undefined;
  resetSshOwnerProductionOwnerForTest();
  resetSshOwnerStartupGateForTest();
}

/**
 * Production sibling of `configureDevSshOwner`. It resolves the packaged owner
 * for the active profile and records the result. It never throws: a missing or
 * unverified artifact becomes a typed `sshOwnerUnavailable` so the server can
 * keep local features running with SSH closed.
 */
export const configureSshOwner = Effect.fn("configureSshOwner")(function* (
  config: Pick<ServerConfigShape, "mode" | "devUrl" | "stateDir">,
  entryUrl: string = import.meta.url,
  options: ConfigureSshOwnerOptions = {},
) {
  const resolution = yield* resolveArtifact(config, entryUrl, options);
  if (resolution.kind === "unavailable") {
    configuration = { kind: "unavailable", error: resolution.error };
    admission = { kind: "closed", step: "configuration", error: resolution.error };
    launchProfile = undefined;
    return configuration;
  }
  const environment = options.environment ?? process.env;
  const binding = yield* Effect.try({
    try: () =>
      deriveSshOwnerProfileBinding({
        kind: resolution.artifact.profile,
        stateDirectory: config.stateDir,
        environment,
      }),
    catch: (cause) =>
      cause instanceof SshOwnerProfileError
        ? cause
        : new SshOwnerProfileError(
            "owner-profile-unavailable",
            "The SSH owner profile binding could not be derived.",
            cause,
          ),
  }).pipe(
    Effect.catch((error) =>
      Effect.succeed(
        new SshOwnerUnavailableError({
          code: "sshOwnerUnavailable",
          reason: error.reason,
          message: error.message,
        }),
      ),
    ),
  );
  if (binding instanceof SshOwnerUnavailableError) {
    configuration = { kind: "unavailable", error: binding };
    admission = { kind: "closed", step: "configuration", error: binding };
    launchProfile = undefined;
    return configuration;
  }
  launchProfile = {
    ...(options.ownerProfile === undefined
      ? {}
      : { endpoint: { ...options.ownerProfile, kind: resolution.artifact.profile } }),
    binding,
  };
  configuration = { kind: "configured", artifact: resolution.artifact };
  return configuration;
});

function resolveArtifact(
  config: Pick<ServerConfigShape, "mode" | "devUrl" | "stateDir">,
  entryUrl: string,
  options: ConfigureSshOwnerOptions,
) {
  if (options.artifactOverride)
    return Effect.succeed({ kind: "resolved" as const, artifact: options.artifactOverride });
  return resolveSshOwnerArtifact({
    config,
    entryUrl,
    ...(options.environment ? { environment: options.environment } : {}),
    ...(options.platform ? { platform: options.platform } : {}),
    ...(options.arch ? { arch: options.arch } : {}),
    ...(options.trustedManifestEntry ? { trustedManifestEntry: options.trustedManifestEntry } : {}),
  });
}

function startProductionOwner(
  artifact: SshOwnerArtifact,
  sql: SqlClient.SqlClient,
  launch: LaunchProfile | undefined,
): Effect.Effect<SshOwnerProductionHandle, SshOwnerUnavailableError> {
  if (!launch?.endpoint) {
    reportSshOwnerDiagnostic({
      kind: "ownerStartupFailure",
      failure: "trustedEndpointMissing",
    });
    return Effect.fail(
      new SshOwnerUnavailableError({
        code: "sshOwnerUnavailable",
        reason: "owner-profile-unavailable",
        message: `The verified ${artifact.profile} SSH owner has no trusted endpoint profile; SSH stays unavailable and local work continues.`,
      }),
    );
  }
  return startProductionOwnerForBoot({
    artifact,
    profile: launch.endpoint,
    binding: launch.binding,
    sql,
  }).pipe(
    Effect.mapError((error) => {
      reportSshOwnerDiagnostic({ kind: "ownerStartupFailure", failure: error.failure });
      return toSshOwnerUnavailable(error, artifact.profile);
    }),
  );
}

/** Test-only boot probe: starts the owner from the last trusted configuration. */
export const startSshOwnerAfterConfigurationForTest = (sql: SqlClient.SqlClient) =>
  Effect.gen(function* () {
    if (configuration.kind !== "configured") {
      return yield* new SshOwnerUnavailableError({
        code: "sshOwnerUnavailable",
        reason: "owner-profile-unavailable",
        message: "No verified SSH owner configuration is available.",
      });
    }
    return yield* startProductionOwner(configuration.artifact, sql, launchProfile);
  });

/** Owner death after admission is typed-closed; it never falls back to legacy. */
export function closeSshOwnerAdmissionOnOwnerDeath(): void {
  admission = {
    kind: "closed",
    step: "owner-attach",
    error: new SshOwnerUnavailableError({
      code: "sshOwnerUnavailable",
      reason: "owner-died",
      message:
        "The SSH owner exited after admission; SSH stays closed and there is no legacy fallback.",
    }),
  };
}

function recordOutcome(outcome: SshOwnerBootOutcome): void {
  if (outcome.kind === "open") {
    admission = {
      kind: "open",
      profile: outcome.owner.profile,
      artifactPath: outcome.owner.artifactPath,
    };
    return;
  }
  admission =
    outcome.kind === "refused"
      ? { kind: "closed", step: "retirement-marker", error: outcome.error }
      : { kind: "closed", step: outcome.step, error: outcome.error };
}

/**
 * Runs the designed boot order after the state lock and persistence exist, through
 * the W3.6 startup gate.
 */
export const SshOwnerProductionBootLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const config = yield* ServerConfig;
    const sql = yield* SqlClient.SqlClient;
    const instance = yield* BackendInstance;
    const configured = configuration;
    if (configured.kind === "inactive") {
      admission = { kind: "inactive" };
      return;
    }
    if (configured.kind === "unavailable") {
      admission = { kind: "closed", step: "configuration", error: configured.error };
      return;
    }
    let release: (() => Effect.Effect<void>) | undefined;
    const runFork = Effect.runForkWith(yield* Effect.services<never>());
    const boot = runSshOwnerProductionStartup({
      sql,
      profileScope: config.stateDir,
      legacyProfileScope: LEGACY_RETIREMENT_PROFILE_SCOPE,
      artifactPath: configured.artifact.path,
      drainRequested: process.env[SSH_OWNER_DRAIN_IDENTIFIED_ENV] === "1",
      assertLockHeld: Effect.tryPromise({
        try: () => instance.assertHeld(),
        catch: () =>
          new SshOwnerUnavailableError({
            code: "sshOwnerUnavailable",
            reason: "state-lock-failed",
            message: "The backend state lock is no longer held; SSH admission stayed closed.",
          }),
      }),
      startOwner: startProductionOwner(configured.artifact, sql, launchProfile),
      onOutcome: (outcome) =>
        Effect.gen(function* () {
          recordOutcome(outcome);
          if (outcome.kind === "open") {
            respawn.opened();
            release = registerOpenOwner(outcome.owner, () => {
              runFork(Effect.logWarning("SSH owner lost; starting or re-attaching an owner"));
              respawn.lost();
            });
          } else if (outcome.kind === "unavailable") {
            yield* Effect.logWarning("SSH admission stayed closed", {
              step: outcome.step,
              reason: outcome.error.reason,
            });
            respawn.failed();
          } else
            yield* Effect.logWarning("SSH admission fenced until the legacy drain is recorded", {
              reason: outcome.error.reason,
            });
        }),
    });
    const respawn = makeSshOwnerRespawn({ boot: () => void runFork(boot) });
    // Value-free owner diagnostics (codes, exit status, classified stderr) into the log.
    const unsink = setSshOwnerDiagnosticSink((diagnostic) => {
      runFork(Effect.logWarning("SSH owner diagnostic", diagnostic));
    });
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        respawn.dispose();
        unsink();
      }).pipe(Effect.andThen(release?.() ?? Effect.void)),
    );
    yield* boot;
  }),
);

function registerOpenOwner(
  owner: SshOwnerProductionOwner,
  onLost: () => void,
): () => Effect.Effect<void> {
  const handle = owner as SshOwnerProductionHandle;
  // Every target resolves from the user's SSH config on each acquisition;
  // host names stay names for the owner to resolve.
  const unregister = registerSshOwnerProductionOwner({
    handle,
    // Tag each descriptor with its runtime id: one per-host status, prompts named as the UI asked.
    descriptorFor: async (targetId) =>
      tagDescriptorRuntimeId(await resolveProductionTargetDescriptor(targetId), targetId),
  });
  // U35: hosts verified in an earlier run stay bigbud Git targets after a restart.
  const unregisterTrusted = registerTrustedSshTargetLoader(
    () => handle.listTrustedTargets?.() ?? Promise.resolve([]),
  );
  // A new owner re-probes every target that was reconnecting, so its status settles.
  void reprobeSshTargetsOnOwner(handle);
  handle.onDeath?.(() => {
    noteSshOwnerProductionLost();
    markSshTargetsReconnectingAfterOwnerLoss();
    unregister();
    unregisterTrusted();
    closeSshOwnerAdmissionOnOwnerDeath();
    onLost();
  });
  return () =>
    Effect.sync(() => {
      unregister();
      unregisterTrusted();
    }).pipe(Effect.andThen(handle.shutdown?.() ?? Effect.void));
}
