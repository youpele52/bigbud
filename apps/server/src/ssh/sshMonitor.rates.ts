import type { MonitorSnapshot } from "@bigbud/contracts/system-monitor/types";

import type { SshSystemStatusSample } from "./sshOwnerClient.codec.systemStatus.ts";
import type {
  SshSystemStatusCore,
  SshSystemStatusCpu,
} from "./sshOwnerClient.codec.systemStatus.rows.ts";

/**
 * The CPU counters one owner sample contributes to the next window. The owner
 * recipe never sleeps, so CPU usage is the delta between two successive samples.
 */
export interface SshMonitorCpuWindow {
  readonly cpu: SshSystemStatusCpu | undefined;
  readonly cores: ReadonlyArray<SshSystemStatusCore>;
}

export function cpuWindow(sample: SshSystemStatusSample): SshMonitorCpuWindow {
  return { cpu: sample.cpu, cores: sample.cores };
}

/** Busy share of the counter delta, clamped to 0–100; undefined without progress. */
export function busyPercent(
  before: SshSystemStatusCpu | undefined,
  after: SshSystemStatusCpu | undefined,
): number | undefined {
  const delta = before && after ? after.total - before.total : 0;
  if (!before || !after || delta <= 0) return undefined;
  return Math.max(0, Math.min(100, (100 * (delta - (after.idle - before.idle))) / delta));
}

/** Network rates from the previous snapshot of the same target; the first sample warms up. */
export function applyNetworkRates(
  snapshot: MonitorSnapshot,
  previous: MonitorSnapshot | undefined,
): void {
  const elapsed = previous ? (snapshot.sampledAtMs - previous.sampledAtMs) / 1_000 : 0;
  if (!previous && snapshot.interfaces.some((item) => item.name !== "lo")) {
    const warming = { value: 0, status: "warming" as const, sampledAtMs: snapshot.sampledAtMs };
    snapshot.networkReceivedBytesPerSecond = warming;
    snapshot.networkTransmittedBytesPerSecond = { ...warming };
  }
  if (!previous || elapsed <= 0) return;
  const oldInterfaces = new Map(previous.interfaces.map((item) => [item.name, item]));
  let received = 0;
  let transmitted = 0;
  let measured = false;
  snapshot.interfaces = snapshot.interfaces.map((item) => {
    const old = oldInterfaces.get(item.name);
    const rate = (current?: number, prior?: number) =>
      current !== undefined && prior !== undefined && current >= prior
        ? {
            value: (current - prior) / elapsed,
            status: "ready" as const,
            sampledAtMs: snapshot.sampledAtMs,
          }
        : undefined;
    const down = rate(item.receivedTotalBytes?.value, old?.receivedTotalBytes?.value);
    const up = rate(item.transmittedTotalBytes?.value, old?.transmittedTotalBytes?.value);
    if (item.name !== "lo") {
      measured ||= down !== undefined && up !== undefined;
      received += down?.value ?? 0;
      transmitted += up?.value ?? 0;
    }
    return {
      ...item,
      ...(down ? { receivedBytesPerSecond: down } : {}),
      ...(up ? { transmittedBytesPerSecond: up } : {}),
    };
  });
  if (measured) {
    snapshot.networkReceivedBytesPerSecond = {
      value: received,
      status: "ready",
      sampledAtMs: snapshot.sampledAtMs,
    };
    snapshot.networkTransmittedBytesPerSecond = {
      value: transmitted,
      status: "ready",
      sampledAtMs: snapshot.sampledAtMs,
    };
  }
}
