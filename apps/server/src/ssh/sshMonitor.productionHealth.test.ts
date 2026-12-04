import { afterEach, describe, expect, it } from "vitest";

import {
  publishSshRuntimePhase,
  resetSshConnectionStatesForTest,
  type SshConnectionPhase,
} from "./sshConnectionStates.ts";
import { makeProductionSshMonitorHealth } from "./sshMonitor.productionHealth.ts";

const TARGET = "ssh:host=vps.example&user=dev";
const signal = () => new AbortController().signal;
const sample = (targetId = TARGET, abort = signal()) =>
  makeProductionSshMonitorHealth().sampleHealth(targetId, abort);

afterEach(() => resetSshConnectionStatesForTest());

describe("production SSH monitor health", () => {
  it("reports the exact target's published connected phase as reachable", async () => {
    publishSshRuntimePhase(TARGET, { phase: "connected" });
    expect(await sample()).toBe("reachable");
    expect(await sample("ssh:host=other.example&user=dev")).toBe("unavailable");
  });

  it.each([
    "connecting",
    "reconnecting",
    "needsCredential",
    "disconnected",
  ] satisfies SshConnectionPhase[])("never reports %s as a dead transport", async (phase) => {
    publishSshRuntimePhase(TARGET, { phase });
    expect(await sample()).toBe("unavailable");
  });

  it("keeps a host with missed heartbeats reachable until the gate reconnects", async () => {
    publishSshRuntimePhase(TARGET, { phase: "heartbeatMissed", missedHeartbeats: 1 });
    expect(await sample()).toBe("reachable");
  });

  it("reports an unpublished target as unavailable", async () => {
    expect(await sample()).toBe("unavailable");
  });

  it("reports a cancelled probe as unavailable even when connected", async () => {
    publishSshRuntimePhase(TARGET, { phase: "connected" });
    const aborted = new AbortController();
    aborted.abort();
    expect(await sample(TARGET, aborted.signal)).toBe("unavailable");
  });
});
