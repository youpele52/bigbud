import { describe, expect, it } from "vitest";

import { cpuWindow } from "./sshMonitor.rates.ts";
import { linuxSystemStatusSample as sample } from "./sshMonitor.sample.fixture.ts";
import { buildSshMonitorSnapshot } from "./sshMonitor.snapshot.ts";

const previous = cpuWindow(
  sample({
    cpu: { total: 1000, idle: 800 },
    cores: [{ name: "cpu0", counters: { total: 500, idle: 400 } }],
  }),
);
const current = (overrides: Parameters<typeof sample>[0] = {}) =>
  sample({
    cpu: { total: 1250, idle: 850 },
    cores: [{ name: "cpu0", counters: { total: 600, idle: 450 } }],
    ...overrides,
  });

describe("SSH monitor snapshots from typed owner samples", () => {
  it("computes CPU across two samples and maps memory, disk, network, processes and sensors", () => {
    const snapshot = buildSshMonitorSnapshot(current(), previous, 123456, 1);
    expect(snapshot.cpuPercent?.value).toBe(80);
    expect(snapshot.perCorePercent).toEqual([
      { name: "cpu0", metric: { value: 50, status: "ready", sampledAtMs: 123456 } },
    ]);
    expect(snapshot.logicalCores?.value).toBe(1);
    expect(snapshot.perCoreTruncated).toBe(false);
    expect(snapshot.memoryUsedBytes?.value).toBe(3072 * 1024);
    expect(snapshot.swapUsedBytes?.value).toBe(512 * 1024);
    expect(snapshot.uptimeSeconds?.value).toBe(1234.5);
    expect(snapshot).toMatchObject({ hostname: "vps-1", architecture: "x86_64" });
    expect(snapshot.kernelVersion).toBe("6.1.0");
    expect(snapshot.disks[0]?.mount).toBe("/");
    expect(snapshot.diskCapacityBytes?.value).toBe(10_000 * 1024);
    expect(snapshot.interfaces[0]?.receivedTotalBytes?.value).toBe(1024);
    expect(snapshot.processRows?.[0]).toMatchObject({
      pid: 1,
      name: "init",
      residentBytes: 1024 * 1024,
      startTimeSeconds: 0,
      runTimeSeconds: 1200,
    });
    expect(snapshot.processRows?.[0]?.cpuPercent).toBeUndefined();
    expect(snapshot.processRows?.[0]?.diskReadBytes).toBeUndefined();
    expect(snapshot.temperaturesCelsius[0]?.metric.value).toBe(42);
    expect(snapshot.appResources).toBeUndefined();
    expect(snapshot.summaryStatus).toBe("ready");
  });

  it("refuses unsupported OS samples and missing counters rather than displaying them as live", () => {
    const bsd = { ...sample(), osName: "FreeBSD" };
    expect(() => buildSshMonitorSnapshot(bsd, previous, 1, 1)).toThrow(
      "Unsupported remote OS: FreeBSD",
    );
    const unknown = { ...sample(), osName: "" };
    expect(() => buildSshMonitorSnapshot(unknown, previous, 1, 1)).toThrow(
      "Unsupported remote OS: unknown",
    );
    for (const missing of [
      current({ memoryTotalBytes: 0 }),
      current({ memoryAvailableBytes: undefined }),
      current({ cpu: undefined }),
    ])
      expect(() => buildSshMonitorSnapshot(missing, previous, 1, 1)).toThrow(
        "Missing Linux CPU or memory counters",
      );
    expect(() => buildSshMonitorSnapshot(current(), { ...previous, cpu: undefined }, 1, 1)).toThrow(
      "Missing Linux CPU or memory counters",
    );
  });

  it("marks failed optional commands partial and never presents missing disk, network or processes as ready", () => {
    const failed = current({ filesystems: [], interfaces: [], processes: [] });
    const snapshot = buildSshMonitorSnapshot(failed, previous, 123456, 1);
    expect(snapshot.summaryStatus).toBe("partial");
    expect(snapshot.cpuPercent?.status).toBe("ready");
    expect(snapshot.diskCapacityBytes?.status).toBe("unavailable");
    expect(snapshot.networkReceivedBytesPerSecond?.status).toBe("unavailable");
    expect(snapshot.processStatus).toBe("unavailable");
  });

  it("does not present an unrelated mount as primary capacity when root is absent", () => {
    const data = current({
      filesystems: [
        { filesystem: "/dev/data", mount: "/data", totalBytes: 1, usedBytes: 1, freeBytes: 0 },
      ],
      filesystemsTruncated: true,
    });
    const snapshot = buildSshMonitorSnapshot(data, previous, 123456, 1);
    expect(snapshot.disks[0]?.mount).toBe("/data");
    expect(snapshot.disksTruncated).toBe(true);
    expect(snapshot.diskCapacityBytes?.status).toBe("unavailable");
    expect(snapshot.summaryStatus).toBe("partial");
  });

  it("carries owner bounds, process CPU, core pairing and a missing kernel through", () => {
    const cores = Array.from({ length: 64 }, (_, index) => ({
      name: `cpu${index}`,
      counters: { total: 100, idle: 50 },
    }));
    const wide = cpuWindow(sample({ cores: [{ name: "cpu0" }, ...cores.slice(1)] }));
    const snapshot = buildSshMonitorSnapshot(
      current({
        kernel: undefined,
        hostname: undefined,
        architecture: undefined,
        cores: cores.map(({ name }) => ({ name, counters: { total: 200, idle: 75 } })),
        processes: [{ ...sample().processes[0]!, cpuPercent: 95.5 }],
        processesTruncated: true,
        interfacesTruncated: true,
      }),
      wide,
      2_000_000,
      2,
    );
    expect(snapshot.perCorePercent).toHaveLength(63);
    expect(snapshot.perCorePercent[0]).toMatchObject({ name: "cpu1", metric: { value: 75 } });
    expect(snapshot.logicalCores?.value).toBe(64);
    expect(snapshot.perCoreTruncated).toBe(true);
    expect(snapshot.processRows?.[0]?.cpuPercent?.value).toBe(95.5);
    expect(snapshot.processRows?.[0]?.startTimeSeconds).toBe(800);
    expect(snapshot.processRowsTruncated).toBe(true);
    expect(snapshot.interfacesTruncated).toBe(true);
    expect(snapshot.kernelVersion).toBeUndefined();
    expect(snapshot).toMatchObject({ hostname: "Remote host", architecture: "", baseline: false });
    const noCores = buildSshMonitorSnapshot(current(), cpuWindow(sample({ cores: [] })), 1, 1);
    expect(noCores.logicalCores).toBeUndefined();
    expect(noCores.perCorePercent).toEqual([]);
  });
});
