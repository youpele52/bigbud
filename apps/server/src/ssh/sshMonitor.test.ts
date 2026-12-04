import { describe, expect, it } from "vitest";

import { makeSshMonitorSampler, productionSystemStatusSource } from "./sshMonitor.ts";
import { cpuWindow } from "./sshMonitor.rates.ts";
import { linuxSystemStatusSample } from "./sshMonitor.sample.fixture.ts";
import type { SshSystemStatusSample } from "./sshOwnerClient.codec.systemStatus.ts";
import type { SshOwnerProductionRegistration } from "./sshOwnerProductionRegistry.ts";
import { SshOwnerRequiredError } from "./sshOwnerRequired.ts";

const TARGET = "ssh:host=vps.example&user=dev";

function ownerSample(total: number, idle: number, received: number) {
  return linuxSystemStatusSample({
    cpu: { total, idle },
    interfaces: [{ name: "eth0", receivedBytes: received, transmittedBytes: 2048 }],
    processes: [
      {
        pid: 1,
        parentPid: 0,
        name: "init",
        residentBytes: 1024 * 1024,
        virtualBytes: 2048 * 1024,
        status: "S",
        elapsedSeconds: 1200,
        cpuPercent: 0.5,
      },
    ],
  });
}

function fakeSource(samples: SshSystemStatusSample[]) {
  const calls: string[] = [];
  return {
    calls,
    source: async (target: string) => {
      calls.push(target);
      const next = samples.shift();
      if (next === undefined) throw new Error("no sample");
      return next;
    },
  };
}

describe("owner-backed SSH monitor sampling", () => {
  it("windows CPU across two owner samples and never sleeps inside the recipe", () => {
    const sample = ownerSample(1250, 850, 1);
    expect(cpuWindow(sample)).toEqual({ cpu: { total: 1250, idle: 850 }, cores: sample.cores });
  });

  it("takes a second sample for the first window, then shares one fresh sample", async () => {
    let clock = 1_000;
    const pauses: number[] = [];
    const { calls, source } = fakeSource([
      ownerSample(1000, 800, 1_000),
      ownerSample(1100, 850, 1_000),
      ownerSample(1200, 900, 6_000),
    ]);
    const sample = makeSshMonitorSampler(source, {
      now: () => clock,
      pause: async (ms) => {
        pauses.push(ms);
      },
    });
    const [first, concurrent] = await Promise.all([sample(TARGET), sample(TARGET)]);
    expect(concurrent).toBe(first);
    expect(calls).toHaveLength(2);
    expect(pauses).toEqual([250]);
    expect(first.cpuPercent?.value).toBeCloseTo(50);
    expect(first.networkReceivedBytesPerSecond?.status).toBe("warming");
    clock += 1_000;
    expect(await sample(TARGET)).toBe(first);
    expect(calls).toHaveLength(2);
    clock += 4_000;
    const next = await sample(TARGET);
    expect(calls).toHaveLength(3);
    expect(next.sequence).toBe(2);
    expect(next.cpuPercent?.value).toBeCloseTo(50);
    expect(next.networkReceivedBytesPerSecond).toMatchObject({ status: "ready", value: 1_000 });
  });

  it("never caches a failed sample and bounds the number of targets", async () => {
    const { source } = fakeSource([]);
    const sample = makeSshMonitorSampler(source, { pause: async () => {} });
    await expect(sample(TARGET)).rejects.toThrow("no sample");
    await expect(sample(TARGET)).rejects.toThrow("no sample");
    const busy = makeSshMonitorSampler(() => new Promise<SshSystemStatusSample>(() => {}));
    for (let index = 0; index < 32; index++) void busy(`ssh:host=h${index}&user=dev`);
    await expect(busy("ssh:host=extra&user=dev")).rejects.toThrow(
      "Too many active remote monitors",
    );
  });

  it("refuses typed without a live owner and samples the exact target otherwise", async () => {
    await expect(productionSystemStatusSource(() => undefined)(TARGET)).rejects.toBeInstanceOf(
      SshOwnerRequiredError,
    );
    const bound: string[] = [];
    const live = {
      descriptorFor: async (targetId: string) => ({ targetId, kind: "structured" }),
      handle: {
        target: (descriptor: { targetId: string }) => {
          bound.push(descriptor.targetId);
          return { sampleSystemStatus: async () => ownerSample(1, 0, 1) };
        },
      },
    } as unknown as SshOwnerProductionRegistration;
    expect(await productionSystemStatusSource(() => live)(TARGET)).toEqual(ownerSample(1, 0, 1));
    expect(bound).toEqual([TARGET]);
  });
});
