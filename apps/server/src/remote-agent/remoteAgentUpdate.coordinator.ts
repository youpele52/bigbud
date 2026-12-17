import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import * as ServiceMap from "effect/ServiceMap";

import { assertSshTargetConnected } from "../ssh/sshTargetDisconnects.ts";
import { isSshTargetDisconnected } from "../ssh/sshTargetDisconnects.ts";
import { isRemoteAgentExecutionTarget } from "./remoteAgentDefault.ts";
import { openRemoteAgentControl, type RemoteAgentControl } from "./remoteAgentControl.ts";
import type { RemoteAgentConnection } from "./remoteAgentConnection.ts";
import type { RemoteAgentRuntime } from "./remoteAgentRuntime.ts";
import type { RemoteAgentInstallSource } from "./remoteAgentInstallManager.ts";
import type { RemoteAgentArtifact } from "./remoteAgentArtifact.ts";
import { makeRemoteAgentInstallManager } from "./remoteAgentInstallManager.ts";
import {
  makeRemoteAgentInstallSourceLoader,
  type RemoteAgentInstallSourceLoader,
} from "./remoteAgentInstallSource.ts";
import {
  makeRemoteAgentUpdateScheduler,
  type RemoteAgentUpdateScheduleItem,
  type RemoteAgentUpdateScheduler,
  type RemoteAgentUpdateTrigger,
} from "./remoteAgentUpdate.scheduler.ts";
import { remoteAgentOwners } from "./remoteAgentOwners.ts";
import type { RemoteAgentRegistry } from "./remoteAgentInstall.registry.ts";
import { emptyRemoteAgentRegistry } from "./remoteAgentInstall.registry.ts";
import { makeRemoteAgentDiscovery } from "./remoteAgentUpdate.discovery.ts";
import type { RemoteAgentAdmissionPreparation } from "./remoteAgentUpdate.admission.types.ts";
import { remoteAgentFailureDetail } from "./remoteAgentFailure.ts";
import { makeRemoteAgentAdmissionPreparation } from "./remoteAgentUpdate.admission.ts";
import { makeRemoteAgentPreparationQueue } from "./remoteAgentUpdate.queue.ts";
import { statusFromState, type RemoteAgentUpdateStatus } from "./remoteAgentUpdate.status.ts";
import {
  remoteAgentInventoryCapacityIssue,
  type RemoteAgentInventoryCapacityIssue,
} from "./remoteAgentUpdate.inventory.ts";

import type {
  RemoteAgentUpdatePolicyRequest,
  RemoteAgentUpdateTargetIdentity,
  RemoteAgentUpdatePolicyDecision,
  RemoteAgentUpdatePolicy,
} from "./remoteAgentUpdate.policy.ts";
export type {
  RemoteAgentUpdateTargetIdentity,
  RemoteAgentUpdatePolicyRequest,
  RemoteAgentUpdatePolicyDecision,
  RemoteAgentUpdatePolicy,
} from "./remoteAgentUpdate.policy.ts";

export interface RemoteAgentUpdateCoordinatorShape {
  readonly activated?: (target: string, buildId: string, version: string) => Promise<void>;
  readonly setMaintenancePolicy: (policy: RemoteAgentUpdatePolicy | undefined) => void;
  readonly listEligibleTargets: () => Promise<ReadonlyArray<RemoteAgentUpdateTargetIdentity>>;
  readonly checkRelease?: (target: RemoteAgentUpdateTargetIdentity) => Promise<string>;
  readonly prepareScheduledCandidate: (target: RemoteAgentUpdateTargetIdentity) => Promise<void>;
  readonly authorizeFreshActivation: (
    target: RemoteAgentUpdateTargetIdentity,
    requestId: string,
    registryRevision: number,
  ) => Promise<RemoteAgentUpdatePolicyDecision>;
  readonly start: Effect.Effect<void, never, Scope.Scope>;
  readonly enqueue: (input: {
    readonly target: string;
    readonly trigger: RemoteAgentUpdateTrigger;
    readonly authenticated?: boolean;
  }) => void;
  readonly retry: (target: string) => void;
  readonly sourceChanged: () => Promise<void>;
  readonly getStatus: (
    target: string,
    reconnectRequestId?: string,
  ) => Promise<RemoteAgentUpdateStatus>;
  readonly drain: () => Promise<void>;
  /** Forget cached registry state after the target's agent was removed. */
  readonly forget?: (target: string) => void;
  readonly prepareForAdmission: (
    target: string,
    requestId: string,
  ) => Promise<RemoteAgentAdmissionPreparation>;
  readonly prepareManualForAdmission: (
    target: string,
    requestId: string,
    exactBuildId?: string,
  ) => Promise<RemoteAgentAdmissionPreparation>;
}

export class RemoteAgentUpdateCoordinator extends ServiceMap.Service<
  RemoteAgentUpdateCoordinator,
  RemoteAgentUpdateCoordinatorShape
>()("bigbud/remote-agent/RemoteAgentUpdateCoordinator") {}

export interface RemoteAgentUpdateCoordinatorDependencies {
  readonly installManager?: {
    readonly resolveArtifact: ReturnType<typeof makeRemoteAgentInstallManager>["resolveArtifact"];
    readonly install: (input: {
      readonly executionTargetId: string;
      readonly source: RemoteAgentInstallSource;
      readonly signal?: AbortSignal;
    }) => Promise<{ readonly artifact: RemoteAgentArtifact }>;
    readonly cleanup?: (target: string) => Promise<unknown>;
  };
  readonly loadInstallSource?: RemoteAgentInstallSourceLoader;
  readonly openControl?: (target: string) => Promise<RemoteAgentControl>;
  readonly knownTargets?: () => Promise<ReadonlyArray<string>>;
  readonly hasReusableCredentials?: (target: string) => boolean | Promise<boolean>;
  readonly connect?: (
    target: string,
    runtime: RemoteAgentRuntime,
  ) => RemoteAgentConnection | Promise<RemoteAgentConnection>;
  readonly logger?: (cause: unknown, target?: string) => void;
  readonly scheduler?: RemoteAgentUpdateScheduler;
}

async function isReusableTarget(
  target: string,
  check: (target: string) => boolean | Promise<boolean>,
): Promise<boolean> {
  try {
    return await check(target);
  } catch {
    return false;
  }
}

function defaultTargetList(): Promise<ReadonlyArray<string>> {
  try {
    return remoteAgentOwners().knownTargets?.() ?? Promise.resolve([]);
  } catch {
    return Promise.resolve([]);
  }
}

function stateKey(target: string, root: string): string {
  return `${target}\u0000${root}`;
}

export function makeRemoteAgentUpdateCoordinator(
  dependencies: RemoteAgentUpdateCoordinatorDependencies = {},
): RemoteAgentUpdateCoordinatorShape {
  const manager = dependencies.installManager ?? makeRemoteAgentInstallManager();
  const loadSource = dependencies.loadInstallSource ?? makeRemoteAgentInstallSourceLoader();
  const openControl = dependencies.openControl ?? openRemoteAgentControl;
  const hasReusableCredentials =
    dependencies.hasReusableCredentials ??
    // The owner authenticates; a connected (not user-disconnected) target is enough here.
    (async (target) => {
      assertSshTargetConnected(target);
      return true;
    });
  const logger =
    dependencies.logger ??
    ((cause, target) => {
      void Effect.runPromise(
        Effect.logWarning("remote agent update preparation failed", {
          target,
          cause: remoteAgentFailureDetail(cause),
        }),
      );
    });
  let scheduler: RemoteAgentUpdateScheduler;
  const runPreparation = makeRemoteAgentPreparationQueue();
  const rootByTarget = new Map<string, string>();
  const stateByRoot = new Map<string, RemoteAgentRegistry>();
  let maintenancePolicy: RemoteAgentUpdatePolicy | undefined;

  const onState = (target: string, control: RemoteAgentControl, state: RemoteAgentRegistry) => {
    rootByTarget.set(target, control.root);
    stateByRoot.set(stateKey(target, control.root), state);
  };
  const discover = makeRemoteAgentDiscovery({
    manager,
    loadSource,
    onState,
    ...(dependencies.connect ? { connect: dependencies.connect } : {}),
  });
  const decide = async (
    request: RemoteAgentUpdatePolicyRequest,
  ): Promise<RemoteAgentUpdatePolicyDecision> => {
    const policy = maintenancePolicy;
    if (!policy) return { allowed: false };
    try {
      return await policy(request);
    } catch (cause) {
      logger(
        cause,
        "target" in request ? request.target.executionTargetId : request.executionTargetId,
      );
      return { allowed: false };
    }
  };
  const prepare = async (target: string, item: RemoteAgentUpdateScheduleItem): Promise<void> => {
    // Only the explicit retry path remains on the legacy scheduler.
    if (
      !item.forceRetry ||
      !isRemoteAgentExecutionTarget(target) ||
      isSshTargetDisconnected(target)
    )
      return;
    if (!(await isReusableTarget(target, hasReusableCredentials))) return;
    const control = await openControl(target);
    rootByTarget.set(target, control.root);
    await runPreparation(stateKey(target, control.root), async () => {
      await discover(target, control, { refreshSource: false, forceRetry: true });
    });
  };

  const authorizeFreshActivation = async (
    target: RemoteAgentUpdateTargetIdentity,
    requestId: string,
    registryRevision: number,
  ): Promise<RemoteAgentUpdatePolicyDecision> => {
    if (
      isSshTargetDisconnected(target.executionTargetId) ||
      rootByTarget.get(target.executionTargetId) !== target.root
    )
      return { allowed: false };
    return decide({
      action: "fresh-activation",
      target,
      registryRevision,
      requestId,
    });
  };
  const knownTargets = dependencies.knownTargets ?? defaultTargetList;
  scheduler =
    dependencies.scheduler ??
    makeRemoteAgentUpdateScheduler({
      discoverTargets: async () => [],
      refreshSource: () => loadSource.refresh(),
      check: prepare,
      onError: logger,
    });

  let started = false;
  const start = Effect.gen(function* () {
    if (started) return;
    started = true;
    // Legacy startup/authentication/source polling is intentionally disabled.
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        scheduler.stop();
        started = false;
      }),
    );
  });

  const reusable = async ({ executionTargetId: id, root }: RemoteAgentUpdateTargetIdentity) =>
    isRemoteAgentExecutionTarget(id) &&
    !isSshTargetDisconnected(id) &&
    rootByTarget.get(id) === root &&
    (await isReusableTarget(id, hasReusableCredentials));

  const coordinator: RemoteAgentUpdateCoordinatorShape = {
    start,
    activated: async (target, buildId, version) => {
      const root = rootByTarget.get(target);
      if (root && maintenancePolicy)
        await maintenancePolicy({
          action: "activated",
          target: { executionTargetId: target, root },
          buildId,
          version,
        });
    },
    setMaintenancePolicy: (policy) => {
      maintenancePolicy = policy;
    },
    listEligibleTargets: async () => {
      const targets = await knownTargets();
      const eligible: RemoteAgentUpdateTargetIdentity[] = [];
      for (const executionTargetId of new Set(targets)) {
        const root = rootByTarget.get(executionTargetId);
        if (!root || !isRemoteAgentExecutionTarget(executionTargetId)) continue;
        eligible.push({ executionTargetId, root });
      }
      return eligible;
    },
    checkRelease: async (target) => {
      if (!(await reusable(target))) throw new Error("Remote agent unavailable");
      const source = await loadSource.refresh();
      if (!(await reusable(target))) throw new Error("Remote agent changed");
      const { artifact } = await manager.resolveArtifact({
        executionTargetId: target.executionTargetId,
        source,
        verifySignature: true,
      });
      return artifact.version;
    },
    prepareScheduledCandidate: async (target) => {
      const preflight = await decide({
        action: "preflight",
        executionTargetId: target.executionTargetId,
      });
      if (!preflight.allowed || !(await reusable(target))) return;
      const control = await openControl(target.executionTargetId);
      rootByTarget.set(target.executionTargetId, control.root);
      if (control.root !== target.root) return;
      await runPreparation(stateKey(target.executionTargetId, target.root), async () => {
        const state = await control.registry.read();
        const permission = await decide({
          action: "scheduled-candidate",
          target,
          registryRevision: state.revision,
        });
        if (!permission.allowed || rootByTarget.get(target.executionTargetId) !== target.root)
          return;
        await discover(target.executionTargetId, control, {
          refreshSource: true,
          forceRetry: false,
          authorizeEffects: async () => {
            const latestPreflight = await decide({
              action: "preflight",
              executionTargetId: target.executionTargetId,
            });
            if (
              !latestPreflight.allowed ||
              rootByTarget.get(target.executionTargetId) !== target.root
            )
              return false;
            const current = await control.registry.read();
            const recheck = await decide({
              action: "scheduled-candidate",
              target,
              registryRevision: current.revision,
            });
            return recheck.allowed && recheck.policyRevision === permission.policyRevision;
          },
        });
      });
    },
    authorizeFreshActivation,
    enqueue: (input) => {
      if (input.trigger === "explicit-retry") scheduler.enqueue(input.target, input.trigger);
    },
    retry: (target) => scheduler.enqueue(target, "explicit-retry"),
    sourceChanged: () => Promise.resolve(),
    getStatus: async (target, reconnectRequestId) => {
      if (!(await isReusableTarget(target, hasReusableCredentials)))
        return statusFromState(
          target,
          rootByTarget.get(target) ?? null,
          stateByRoot.get(stateKey(target, rootByTarget.get(target) ?? "")) ??
            emptyRemoteAgentRegistry(),
          true,
          reconnectRequestId,
        );
      const control = await openControl(target);
      rootByTarget.set(target, control.root);
      const state = await control.registry.read();
      stateByRoot.set(stateKey(target, control.root), state);
      let capacityIssue: RemoteAgentInventoryCapacityIssue | null = null;
      try {
        const inventory = await control.inventory?.();
        capacityIssue = inventory ? remoteAgentInventoryCapacityIssue(inventory) : null;
      } catch {
        // Keep status conservative when physical inventory cannot be verified.
      }
      return statusFromState(target, control.root, state, false, reconnectRequestId, capacityIssue);
    },
    drain: () => scheduler.drain(),
    forget: (target) => {
      const root = rootByTarget.get(target);
      if (root !== undefined) stateByRoot.delete(stateKey(target, root));
      rootByTarget.delete(target);
    },
    prepareForAdmission: makeRemoteAgentAdmissionPreparation({
      openControl,
      runPreparation,
      targetIdentity: (target, root) => {
        rootByTarget.set(target, root);
        return { executionTargetId: target, root };
      },
      discover,
      authorize: (request) =>
        request.action === "fresh-activation"
          ? authorizeFreshActivation(request.target, request.requestId, request.registryRevision)
          : decide(request),
    }),
    prepareManualForAdmission: makeRemoteAgentAdmissionPreparation({
      openControl,
      runPreparation,
      manual: true,
      discover,
      targetIdentity: (target, root) => {
        rootByTarget.set(target, root);
        return { executionTargetId: target, root };
      },
      authorize: (request) => decide(request),
    }),
  };
  return coordinator;
}
