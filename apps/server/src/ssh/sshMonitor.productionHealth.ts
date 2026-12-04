import type { SshMonitorHealthOwner } from "./sshMonitor.healthOwner.ts";
import { sshRuntimePhase, type SshConnectionPhase } from "./sshConnectionStates.ts";

/**
 * Production SSH monitor reachability: the server's published phase for the exact target.
 *
 * The owner refuses a direct SampleHealth for master-backed production targets by design
 * (it would bypass the master's lease and sign-in), so reachability follows the phase the
 * owner gate publishes, kept fresh by the gate handshake and heartbeat while the host is in
 * use. After the heartbeat's idle window a dead link can still read `connected`; the first
 * monitor sample runs through the same gate, which detects the loss and publishes it.
 * `connected` is `reachable`, and so is `heartbeatMissed`: the gate stays connected until
 * missed heartbeats turn into `reconnecting`, and the web keeps the host verified meanwhile. Every other or missing phase is `unavailable`, never
 * `unreachable`, which would forget the target until a sidebar re-verification and hide a
 * host that is reconnecting on its own.
 *
 * @module sshMonitor.productionHealth
 */
const REACHABLE_PHASES: ReadonlySet<SshConnectionPhase> = new Set(["connected", "heartbeatMissed"]);

export function makeProductionSshMonitorHealth(): SshMonitorHealthOwner {
  return {
    async sampleHealth(targetId, signal) {
      if (signal.aborted) return "unavailable";
      const phase = sshRuntimePhase(targetId);
      return phase !== undefined && REACHABLE_PHASES.has(phase) ? "reachable" : "unavailable";
    },
  };
}
