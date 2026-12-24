import {
  parseRemoteAgentArtifactManifest,
  remoteAgentTargetCandidates,
  selectRemoteAgentArtifact,
  verifyRemoteAgentArtifactBytes,
  verifyRemoteAgentArtifactSignature,
  type RemoteAgentArtifact,
  type RemoteAgentArtifactManifest,
  type RemoteAgentArtifactTrustStore,
  type RemoteAgentTargetTriple,
} from "./remoteAgentArtifact.ts";
import { installRemoteAgentArtifact, type RemoteAgentInstallPaths } from "./remoteAgentInstall.ts";
import { openRemoteAgentControl, type RemoteAgentControl } from "./remoteAgentControl.ts";
import { stageRemoteAgentBuild } from "./remoteAgentInstall.stage.ts";
import { cleanupRemoteAgentBuilds } from "./remoteAgentInstall.cleanup.ts";
import { prepareRemoteAgentInstallCapacity } from "./remoteAgentInstall.capacity.ts";
import { remoteAgentRuntimeSummary } from "./remoteAgentStatus.ts";
import { buildRemoteAgentIdentityProbeCommand } from "./remoteAgentConnection.ts";
import { probeRemoteAgentPlatform, type RemoteAgentPlatformInfo } from "./remoteAgentPlatform.ts";
import { SshOwnerRequiredError } from "../ssh/sshOwnerRequired.ts";
import type { RemoteAgentCommandRunner } from "./remoteAgentCommand.types.ts";
import { assertInstalledRemoteAgentCheck } from "./remoteAgentInstallManager.verify.ts";
import { makeOwnerRemoteAgentInstallDependencies } from "./remoteAgentControl.owner.install.ts";
import { remoteAgentOwnerSelection } from "./remoteAgentControl.selection.ts";
import { downloadRemoteAgentArtifact } from "./remoteAgentArtifactDownload.ts";
import {
  RemoteAgentRemoteCommandError,
  runRemoteAgentDiagnosedCommand,
} from "./remoteAgentDiagnostics.ts";
import {
  adoptRemoteAgentPlacedArtifact,
  probeRemoteAgentPlacedArtifact,
  type RemoteAgentPlacedState,
} from "./remoteAgentInstall.inbox.ts";
import { assertRemoteAgentPreflight } from "./remoteAgentInstall.preflight.ts";
import { remoteAgentOwners } from "./remoteAgentOwners.ts";
import {
  listRemoteAgentTerminalOwners,
  removeRemoteAgentInstallation,
  resumeRemoteAgentRemoval,
  type RemoteAgentTerminalOwnerList,
} from "./remoteAgentInstall.remove.ts";

import { RemoteAgentInstallManagerError } from "./remoteAgentInstallManager.verify.ts";
export { RemoteAgentInstallManagerError };

export interface RemoteAgentInstallSource {
  readonly manifest: RemoteAgentArtifactManifest;
  readonly trustStore: RemoteAgentArtifactTrustStore;
  readonly allowUntrustedDevelopmentArtifact?: true;
  /**
   * Set only by the install-source loader when local env (BIGBUD_REMOTE_AGENT_INSTALL_SOURCE_PATH
   * or _URL) chose the source: its trust store is the operator's and is not checked against the
   * pinned release keys. `parseRemoteAgentInstallSource` never copies it from downloaded JSON.
   */
  readonly localTrustOverride?: true;
}

import type {
  RemoteAgentInstallResult,
  RemoteAgentResolvedArtifact,
} from "./remoteAgentInstallManager.result.ts";
export type {
  RemoteAgentInstallResult,
  RemoteAgentResolvedArtifact,
} from "./remoteAgentInstallManager.result.ts";
import { remoteAgentArtifactBuildId } from "./remoteAgentRuntime.ts";

interface RemoteAgentInstallManagerDependencies {
  readonly openControl: (executionTargetId: string) => Promise<RemoteAgentControl>;
  readonly probePlatform: (executionTargetId: string) => Promise<RemoteAgentPlatformInfo>;
  readonly readArtifactBytes: (
    artifact: RemoteAgentArtifact,
    signal?: AbortSignal,
  ) => Promise<Uint8Array>;
  readonly installArtifact: (input: {
    readonly executionTargetId: string;
    readonly artifact: RemoteAgentArtifact;
    readonly targetTriple: RemoteAgentTargetTriple;
    readonly bytes: Uint8Array;
    readonly trustStore: RemoteAgentArtifactTrustStore;
    readonly skipSignatureVerification?: boolean;
    readonly reservationId?: string;
  }) => Promise<RemoteAgentInstallPaths>;
  readonly runRemoteCommand: RemoteAgentCommandRunner;
  readonly probePlacedArtifact: (
    executionTargetId: string,
    artifact: RemoteAgentArtifact,
  ) => Promise<RemoteAgentPlacedState>;
  readonly adoptPlacedArtifact: (input: {
    readonly executionTargetId: string;
    readonly artifact: RemoteAgentArtifact;
    readonly targetTriple: RemoteAgentTargetTriple;
    readonly reservationId?: string;
  }) => Promise<RemoteAgentInstallPaths>;
  readonly verifyInstalledAgent: (input: {
    readonly binaryPath: string;
    readonly targetTriple: RemoteAgentTargetTriple;
    readonly executionTargetId: string;
    readonly version: string;
    readonly buildDigest: string;
    readonly protocolMajor: number;
    readonly protocolMinor: number;
  }) => Promise<void>;
  readonly beginRetirement?: (executionTargetId: string, generation: string) => Promise<() => void>;
  readonly referencedBuildIds?: (executionTargetId: string) => Promise<ReadonlySet<string>>;
  readonly terminalOwners?: (executionTargetId: string) => Promise<RemoteAgentTerminalOwnerList>;
  /** Finishes an interrupted removal; true when it deleted the tree (default: remote command). */
  readonly resumeRemoval?: (control: RemoteAgentControl) => Promise<boolean>;
}

const refuseRemoteCommand: RemoteAgentCommandRunner = async () => {
  throw new SshOwnerRequiredError();
};

function defaultDependencies(
  runRemoteCommand: RemoteAgentCommandRunner,
): RemoteAgentInstallManagerDependencies {
  return {
    openControl: (executionTargetId) => openRemoteAgentControl(executionTargetId, runRemoteCommand),
    probePlatform: probeRemoteAgentPlatform,
    readArtifactBytes: (artifact, signal) =>
      downloadRemoteAgentArtifact(artifact, signal ? { signal } : {}),
    installArtifact: installRemoteAgentArtifact,
    runRemoteCommand,
    probePlacedArtifact: (executionTargetId, artifact) =>
      probeRemoteAgentPlacedArtifact(runRemoteCommand, executionTargetId, artifact).catch(
        (cause: unknown) => {
          // Placement is an optimisation: a failed probe falls back to the verified upload.
          if (cause instanceof RemoteAgentRemoteCommandError) return "absent" as const;
          throw cause;
        },
      ),
    adoptPlacedArtifact: (input) => adoptRemoteAgentPlacedArtifact(runRemoteCommand, input),
    verifyInstalledAgent: async (input) => {
      const { stdout } = await runRemoteAgentDiagnosedCommand(runRemoteCommand, "check", {
        executionTargetId: input.executionTargetId,
        command: "sh",
        args: ["-lc", buildRemoteAgentIdentityProbeCommand(input.binaryPath)],
        timeoutMs: 30_000,
        maxBufferBytes: 64 * 1024,
      });
      assertInstalledRemoteAgentCheck(stdout, input);
    },
  };
}

export function makeRemoteAgentInstallManager(
  overrides: Partial<RemoteAgentInstallManagerDependencies> = {},
) {
  // U25: every remote step routes through the live SSH owner. A step the owner does not
  // serve is refused; `runRemoteCommand` is only the injected command seam.
  const owner = overrides.runRemoteCommand ? undefined : remoteAgentOwnerSelection();
  const dependencies = {
    ...defaultDependencies(overrides.runRemoteCommand ?? refuseRemoteCommand),
    ...(owner ? makeOwnerRemoteAgentInstallDependencies(owner) : {}),
    ...overrides,
  };
  const baseDependencies = dependencies;
  const installTails = new Map<string, Promise<void>>();

  const withInstallLock = async <A>(executionTargetId: string, run: () => Promise<A>) => {
    const previous = installTails.get(executionTargetId) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => gate);
    installTails.set(executionTargetId, tail);
    await previous;
    try {
      return await run();
    } finally {
      release();
      if (installTails.get(executionTargetId) === tail) {
        installTails.delete(executionTargetId);
      }
    }
  };

  const resolveArtifact = async (input: {
    readonly executionTargetId: string;
    readonly source: RemoteAgentInstallSource;
    readonly verifySignature?: boolean;
    readonly helperOwner?: ReturnType<typeof remoteAgentOwnerSelection>;
  }): Promise<RemoteAgentResolvedArtifact> => {
    const probe = input.helperOwner
      ? makeOwnerRemoteAgentInstallDependencies(input.helperOwner).probePlatform!
      : dependencies.probePlatform;
    const platform = await probe(input.executionTargetId);
    if (!platform.targetTriple) {
      throw new RemoteAgentInstallManagerError(
        `Remote agent is unsupported on ${platform.operatingSystem}/${platform.architecture}.`,
      );
    }
    // Prefer the static musl build when published; glibc remains for transition manifests.
    const artifact = selectRemoteAgentArtifact(
      input.source.manifest,
      remoteAgentTargetCandidates(platform.targetTriple, platform.preflight?.libc.family),
    );
    if (input.verifySignature && !input.source.allowUntrustedDevelopmentArtifact) {
      verifyRemoteAgentArtifactSignature(artifact, input.source.trustStore);
    }
    return { platform, targetTriple: artifact.targetTriple, artifact };
  };

  return {
    resolveArtifact,
    /** Remove `~/.bigbud/agent` under the same per-target lock as install and replace. */
    remove: (input: {
      readonly executionTargetId: string;
      readonly closeLocalConnections?: () => void;
      readonly markRemoving?: () => () => void;
    }) =>
      withInstallLock(input.executionTargetId, async () =>
        removeRemoteAgentInstallation({
          control: await dependencies.openControl(input.executionTargetId),
          terminalOwners: () =>
            (dependencies.terminalOwners ?? listRemoteAgentTerminalOwners)(input.executionTargetId),
          ...(input.closeLocalConnections
            ? { closeLocalConnections: input.closeLocalConnections }
            : {}),
          ...(input.markRemoving ? { markRemoving: input.markRemoving } : {}),
        }),
      ),
    cleanup: async (executionTargetId: string) => {
      let control = await dependencies.openControl(executionTargetId);
      if (await (dependencies.resumeRemoval ?? resumeRemoteAgentRemoval)(control))
        control = await dependencies.openControl(executionTargetId);
      let referencedBuildIds: (() => Promise<ReadonlySet<string>>) | undefined;
      if (dependencies.referencedBuildIds) {
        referencedBuildIds = () => dependencies.referencedBuildIds!(executionTargetId);
      } else {
        try {
          const owners = remoteAgentOwners();
          referencedBuildIds = () => owners.referencedBuildIds(executionTargetId);
        } catch {
          // Standalone install-manager tests and pre-persistence bootstrap have no local owner store.
        }
      }
      return cleanupRemoteAgentBuilds(control, referencedBuildIds, executionTargetId);
    },
    install: (input: {
      readonly helperOwner?: ReturnType<typeof remoteAgentOwnerSelection>;
      readonly executionTargetId: string;
      readonly source: RemoteAgentInstallSource;
      readonly signal?: AbortSignal;
    }): Promise<RemoteAgentInstallResult> =>
      withInstallLock(input.executionTargetId, async () => {
        const helper = input.helperOwner;
        if (
          helper &&
          (input.source.allowUntrustedDevelopmentArtifact || input.source.localTrustOverride)
        )
          throw new Error("Terminal setup requires a trusted release.");
        const dependencies = helper
          ? { ...baseDependencies, ...makeOwnerRemoteAgentInstallDependencies(helper) }
          : baseDependencies;
        if (input.signal?.aborted) {
          throw input.signal.reason ?? new DOMException("caller", "AbortError");
        }
        const { platform, targetTriple, artifact } = await resolveArtifact({
          ...input,
          verifySignature: true,
        });
        // Refuse before downloading or uploading when the host cannot install or run the build.
        if (platform.preflight) assertRemoteAgentPreflight(platform.preflight);
        // Pre-placed managed or inbox bytes skip the download and upload entirely.
        const placed = await dependencies.probePlacedArtifact(input.executionTargetId, artifact);
        const placedAdoptable = placed === "managed" || placed === "inbox";
        let adopt = placedAdoptable;
        let bytes = adopt ? null : await dependencies.readArtifactBytes(artifact, input.signal);
        if (bytes) verifyRemoteAgentArtifactBytes(artifact, bytes);
        if (input.signal?.aborted) {
          throw input.signal.reason ?? new DOMException("caller", "AbortError");
        }
        let control = await dependencies.openControl(input.executionTargetId);
        // An interrupted removal finishes first; bytes it deleted are uploaded fresh instead.
        if (helper && (await control.registry.read()).removal)
          throw new Error("Remote agent removal is in progress.");
        if (!helper && (await (dependencies.resumeRemoval ?? resumeRemoteAgentRemoval)(control))) {
          control = await dependencies.openControl(input.executionTargetId);
          if (adopt) {
            adopt = false;
            bytes = await dependencies.readArtifactBytes(artifact, input.signal);
            verifyRemoteAgentArtifactBytes(artifact, bytes);
          }
        }
        const paths = await stageRemoteAgentBuild({
          control,
          artifact,
          authenticated: !input.source.allowUntrustedDevelopmentArtifact,
          terminalOnly: !!helper,
          ...(input.signal ? { signal: input.signal } : {}),
          prepareCapacity: async (capacity) => {
            if (helper) return "not-needed";
            let referencedBuildIds: (() => Promise<ReadonlySet<string>>) | undefined;
            if (dependencies.referencedBuildIds) {
              referencedBuildIds = () => dependencies.referencedBuildIds!(input.executionTargetId);
            } else {
              try {
                const owners = remoteAgentOwners();
                referencedBuildIds = () => owners.referencedBuildIds(input.executionTargetId);
              } catch {
                // Capacity reclamation requires durable local owner evidence.
              }
            }
            return prepareRemoteAgentInstallCapacity({
              target: input.executionTargetId,
              control: capacity.control,
              build: capacity.build,
              inventory: capacity.inventory,
              ...(referencedBuildIds ? { referencedBuildIds } : {}),
              ...(dependencies.beginRetirement
                ? {
                    beginRetirement: (generation) =>
                      dependencies.beginRetirement!(input.executionTargetId, generation),
                  }
                : {}),
            });
          },
          installAndCheck: async (binaryPath, reservationId) => {
            const installed = bytes
              ? await dependencies.installArtifact({
                  executionTargetId: input.executionTargetId,
                  artifact,
                  targetTriple,
                  bytes,
                  trustStore: input.source.trustStore,
                  ...(input.source.allowUntrustedDevelopmentArtifact
                    ? { skipSignatureVerification: true }
                    : {}),
                  reservationId,
                })
              : await dependencies.adoptPlacedArtifact({
                  executionTargetId: input.executionTargetId,
                  artifact,
                  targetTriple,
                  reservationId,
                });
            await dependencies.verifyInstalledAgent({
              executionTargetId: input.executionTargetId,
              binaryPath,
              targetTriple,
              version: artifact.version,
              buildDigest: artifact.buildDigest,
              protocolMajor: artifact.protocolMajor,
              protocolMinor: artifact.protocolMinor,
            });
            return installed;
          },
        });
        const registry = await control.registry.read();
        const installed =
          helper && registry.builds.find((b) => b.id === remoteAgentArtifactBuildId(artifact));
        return {
          ...(installed ? { helperRuntime: installed.runtime } : {}),
          runtimeSummary: remoteAgentRuntimeSummary(registry),
          status: "staged",
          placement: adopt && placedAdoptable ? placed : "upload",
          inboxConflict: placed === "inbox-conflict",
          platform,
          targetTriple,
          artifact,
          paths,
          binaryPath: paths.installedBinary,
        };
      }),
  };
}

export function parseRemoteAgentInstallSource(value: unknown): RemoteAgentInstallSource {
  if (typeof value !== "object" || value === null) {
    throw new RemoteAgentInstallManagerError("Remote agent install source must be an object.");
  }
  const source = value as { manifest?: unknown; trustStore?: unknown };
  if (!source.trustStore || typeof source.trustStore !== "object") {
    throw new RemoteAgentInstallManagerError("Remote agent install trust store is required.");
  }
  return {
    manifest: parseRemoteAgentArtifactManifest(source.manifest),
    trustStore: source.trustStore as RemoteAgentArtifactTrustStore,
  };
}
