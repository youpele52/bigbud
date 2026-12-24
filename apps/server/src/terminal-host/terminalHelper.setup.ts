import { isDeepStrictEqual } from "node:util";
import { TerminalHelperTarget } from "@bigbud/contracts/core/settings.terminalLifecycle.ts";
import * as Schema from "effect/Schema";
import { isSshTargetDisconnected } from "../ssh/sshTargetDisconnects.ts";
import { descriptorServesTarget } from "../ssh/sshOwnerProductionTargets.ts";
import { connectProductionTerminalHelper } from "../remote-agent/remoteAgentConnection.owner.production.terminal.ts";
import { openOwnerRemoteAgentControl } from "../remote-agent/remoteAgentControl.owner.install.ts";
import { remoteAgentOwnerSelection } from "../remote-agent/remoteAgentControl.selection.ts";
import type { RemoteAgentInstaller } from "../remote-agent/remoteAgentServerLayer.ts";
import { remoteAgentBuildId, remoteAgentRuntimeEqual } from "../remote-agent/remoteAgentRuntime.ts";
import { verifyTerminalHelper } from "./terminalHelper.protocol.ts";

const defaults = {
  select: remoteAgentOwnerSelection,
  connect: connectProductionTerminalHelper,
  control: openOwnerRemoteAgentControl,
};
const inFlight = new Set<string>();
const refused = () =>
  new Error(
    "Terminal setup requires a verified SSH connection and a compatible signed Linux release.",
  );

/** Explicit setup only. Never promote a workspace build or launch a user shell here. */
export async function setupTerminalHelper(
  id: string,
  installer: RemoteAgentInstaller,
  signal: AbortSignal,
  deps = defaults,
): Promise<void> {
  signal.throwIfAborted();
  if (!Schema.is(TerminalHelperTarget)(id) || !installer.installTerminalHelper) throw refused();
  if (inFlight.has(id)) throw new Error("Terminal setup is already running for this target.");
  inFlight.add(id);
  try {
    const selection = deps.select();
    const live = selection.owner();
    if (
      !live ||
      !live.handle.capabilities?.has("terminal.helperStart") ||
      !live.handle.capabilities.has("terminal.helperLease")
    )
      throw refused();
    const epoch = Buffer.from(live.handle.ownerEpoch);
    const sameOwner = () =>
      !isSshTargetDisconnected(id) &&
      !signal.aborted &&
      selection.owner() === live &&
      live.handle.state() === "open" &&
      epoch.length > 0 &&
      epoch.equals(live.handle.ownerEpoch);
    if (!sameOwner()) throw refused();
    const descriptor = structuredClone(await live.descriptorFor(id));
    if (!descriptorServesTarget(descriptor, id) || !sameOwner()) throw refused();
    const target = live.handle.target(descriptor, { signal });
    const generation = Buffer.from(target.generation);
    const current = () =>
      sameOwner() && generation.length > 0 && generation.equals(target.generation);
    if (!current()) throw refused();
    // Every installer operation must still refer to the originally approved host/account.
    const fixed = {
      ...live,
      descriptorFor: async (target: string) => {
        if (
          target !== id ||
          !current() ||
          !isDeepStrictEqual(descriptor, await live.descriptorFor(id)) ||
          !current()
        )
          throw refused();
        return descriptor;
      },
    };
    const pinned = { ...selection, owner: () => (current() ? fixed : undefined) };
    await fixed.descriptorFor(id);
    const runtime = await installer.installTerminalHelper(id, signal, pinned);
    signal.throwIfAborted();
    await fixed.descriptorFor(id);
    const { connection, hello } = await deps.connect(
      { executionTargetId: id, runtime, start: "setup", signal },
      pinned,
    );
    try {
      verifyTerminalHelper(hello);
      await fixed.descriptorFor(id);
      const control = await deps.control(pinned, id);
      const buildId = remoteAgentBuildId(runtime);
      await control.registry.update((state) => {
        signal.throwIfAborted();
        const build = state.builds.find((b) => b.id === buildId);
        const stage = state.stages.find(
          (s) =>
            s.id === `terminal-${runtime.sha256}` &&
            s.buildId === buildId &&
            s.phase === "published",
        );
        if (
          !current() ||
          !stage ||
          state.removal ||
          !build?.authenticated ||
          build.binary !== "present" ||
          build.health === "quarantined" ||
          !remoteAgentRuntimeEqual(build.runtime, runtime) ||
          state.retirementReservations.some((r) => r.buildId === buildId && r.phase !== "failed")
        )
          throw refused();
        // A published receipt, not a permanent resource pin: normal cleanup can retire unused bytes.
        const previous = state.stages.find((s) => s.id === "terminal-ready");
        if (previous?.phase === "published" && previous.buildId === buildId) return state;
        return {
          ...state,
          revision: state.revision + 1,
          stages: [
            ...state.stages.filter((s) => s.id !== "terminal-ready"),
            { ...stage, id: "terminal-ready" },
          ],
        };
      });
      await fixed.descriptorFor(id);
    } finally {
      await connection.closeConfirmed();
    }
  } finally {
    inFlight.delete(id);
  }
}
