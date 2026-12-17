import type { RemoteAgentControl } from "./remoteAgentControl.ts";
import {
  compareRemoteAgentVersions,
  type makeRemoteAgentDiscovery,
} from "./remoteAgentUpdate.discovery.ts";
import { readyRemoteAgentStableSelection } from "./remoteAgentAdmission.selection.ts";
import { remoteAgentFailureDetail } from "./remoteAgentFailure.ts";
import type { RemoteAgentAdmissionPreparation } from "./remoteAgentUpdate.admission.types.ts";
import type {
  RemoteAgentUpdatePolicyDecision,
  RemoteAgentUpdatePolicyRequest,
  RemoteAgentUpdateTargetIdentity,
} from "./remoteAgentUpdate.coordinator.ts";

/** Fresh admission may use only an exact candidate separately authorized by policy. */
export function makeRemoteAgentAdmissionPreparation(input: {
  readonly openControl: (target: string) => Promise<RemoteAgentControl>;
  readonly runPreparation: (key: string, run: () => Promise<void>) => Promise<void>;
  readonly targetIdentity: (target: string, root: string) => RemoteAgentUpdateTargetIdentity;
  readonly discover: ReturnType<typeof makeRemoteAgentDiscovery>;
  readonly manual?: boolean;
  readonly authorize: (
    request: RemoteAgentUpdatePolicyRequest,
  ) => Promise<RemoteAgentUpdatePolicyDecision>;
}) {
  return async (
    target: string,
    requestId: string,
    exactBuildId?: string,
  ): Promise<RemoteAgentAdmissionPreparation> => {
    if (!/^[a-zA-Z0-9-]{1,64}$/.test(requestId))
      throw new Error("Invalid fresh connection identity.");
    if (!input.manual) {
      const preflight = await input.authorize({ action: "preflight", executionTargetId: target });
      if (!preflight.allowed) return {};
    }
    const control = await input.openControl(target);
    let result: RemoteAgentAdmissionPreparation = {};
    await input.runPreparation(`${target}\u0000${control.root}`, async () => {
      let state = await control.registry.read();
      const priorAdmission = state.admissions.find((entry) => entry.id === requestId);
      if (
        state.admissionRetirements?.some((entry) => entry.id === requestId) ||
        (priorAdmission &&
          (priorAdmission.phase === "ready" || priorAdmission.buildId !== state.pending))
      )
        return;
      if (input.manual && priorAdmission) {
        if (exactBuildId && exactBuildId !== priorAdmission.buildId) return;
        result = await input.discover(target, control, {
          refreshSource: false,
          forceRetry: false,
          inspectOnly: true,
          exactBuildId: priorAdmission.buildId,
        });
        state = await control.registry.read();
      } else if (input.manual) {
        try {
          result = await input.discover(target, control, {
            refreshSource: true,
            forceRetry: true,
            ...(exactBuildId ? { exactBuildId } : {}),
            onResolved: (identity) => {
              result = identity;
            },
          });
        } catch (cause) {
          const current = await control.registry.read().catch(() => undefined);
          const stable =
            current &&
            [current.current, current.predecessor].some((id) =>
              readyRemoteAgentStableSelection(current, id),
            );
          if (!stable) throw cause;
          result = { ...result, warning: remoteAgentFailureDetail(cause) };
        }
        state = await control.registry.read();
        const installedCurrent = state.builds.find((build) => build.id === state.current);
        const candidate = state.builds.find((build) => build.id === state.pending);
        if (
          installedCurrent?.authenticated &&
          installedCurrent.health === "healthy" &&
          readyRemoteAgentStableSelection(state, installedCurrent.id) &&
          candidate &&
          compareRemoteAgentVersions(installedCurrent.runtime.version, candidate.runtime.version) >
            0
        ) {
          result = {
            requestedBuildId: installedCurrent.id,
            requestedVersion: installedCurrent.runtime.version,
          };
          return;
        }
      }
      if (!input.manual && state.pending) {
        // Re-establish signed identity, but never stage, launch, or install on reconnect.
        try {
          result = await input.discover(target, control, {
            refreshSource: false,
            forceRetry: false,
            inspectOnly: true,
          });
        } catch {
          return;
        }
      }
      if (exactBuildId && result.requestedBuildId !== exactBuildId) return;
      const identity = input.targetIdentity(target, control.root);
      const decision = input.manual
        ? { allowed: true as const, policyRevision: "explicit-manual" }
        : await input.authorize({
            action: "fresh-activation",
            target: identity,
            registryRevision: state.revision,
            requestId,
          });
      if (
        !decision.allowed ||
        !state.pending ||
        result.warning ||
        result.requestedBuildId !== state.pending
      )
        return;
      const pending = state.builds.find((build) => build.id === state.pending);
      const update = state.updates.find(
        (entry) => entry.buildId === state.pending && entry.phase === "ready-for-reconnect",
      );
      const launch = state.launches.find(
        (entry) => entry.buildId === state.pending && entry.phase === "ready" && entry.epoch,
      );
      if (!pending || !update || !launch || update.epoch !== launch.epoch) return;
      result = {
        requestedBuildId: pending.id,
        requestedVersion: pending.runtime.version,
        candidateAuthorization: {
          buildId: pending.id,
          registryRevision: state.revision,
          policyRevision: decision.policyRevision,
          authorize: async (revision) => {
            const current = await control.registry.read();
            if (
              current.pending !== pending.id ||
              !current.builds.some((build) => build.id === pending.id) ||
              current.revision !== revision
            )
              return false;
            const recheck = input.manual
              ? { allowed: true as const, policyRevision: "explicit-manual" }
              : await input.authorize({
                  action: "fresh-activation",
                  target: identity,
                  registryRevision: current.revision,
                  requestId,
                });
            return recheck.allowed && recheck.policyRevision === decision.policyRevision;
          },
        },
      };
    });
    return result;
  };
}
