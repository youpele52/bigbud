import type { MonitorMetric, MonitorSnapshot } from "@bigbud/contracts/system-monitor/types";

import { busyPercent, type SshMonitorCpuWindow } from "./sshMonitor.rates.ts";
import type { SshSystemStatusSample } from "./sshOwnerClient.codec.systemStatus.ts";

const CORE_LIMIT = 64;

/**
 * One System Monitor snapshot from the owner's typed sample and the previous
 * sample's CPU counters. The owner already parsed and bounded the recipe output
 * and refused incomplete runs; this only applies display semantics. A non-Linux
 * sample or one without CPU or memory counters is refused rather than presented
 * as live.
 */
export function buildSshMonitorSnapshot(
  sample: SshSystemStatusSample,
  previous: SshMonitorCpuWindow,
  sampledAtMs: number,
  sequence: number,
): MonitorSnapshot {
  const osName = sample.osName;
  if (osName !== "Linux") throw new Error(`Unsupported remote OS: ${osName || "unknown"}`);
  const metric = (value: number | undefined): MonitorMetric | undefined =>
    value !== undefined && Number.isFinite(value) && value >= 0
      ? { value, status: "ready", sampledAtMs }
      : undefined;
  const optionalMetric = (name: string, value: number | undefined) => {
    const result = metric(value);
    return result ? { [name]: result } : {};
  };
  const ready = (value: number) => ({ value, status: "ready" as const, sampledAtMs });
  const total = sample.memoryTotalBytes;
  const available = sample.memoryAvailableBytes;
  if (!total || available === undefined || !previous.cpu || !sample.cpu)
    throw new Error("Missing Linux CPU or memory counters");
  const perCorePercent = previous.cores.flatMap((core, index) => {
    const value = busyPercent(core.counters, sample.cores[index]?.counters);
    return value === undefined ? [] : [{ name: core.name, metric: metric(value)! }];
  });
  const disks = sample.filesystems.map((disk) => ({
    name: disk.filesystem,
    filesystem: disk.filesystem,
    mount: disk.mount,
    totalBytes: ready(disk.totalBytes),
    usedBytes: ready(disk.usedBytes),
    freeBytes: ready(disk.freeBytes),
  }));
  const root = disks.find((disk) => disk.mount === "/");
  const interfaces = sample.interfaces.map((item) => ({
    name: item.name,
    receivedTotalBytes: ready(item.receivedBytes),
    transmittedTotalBytes: ready(item.transmittedBytes),
  }));
  const processRows = sample.processes.map((row) => ({
    pid: row.pid,
    parentPid: row.parentPid,
    name: row.name,
    status: row.status,
    startTimeSeconds: Math.max(0, sampledAtMs / 1000 - row.elapsedSeconds),
    runTimeSeconds: row.elapsedSeconds,
    residentBytes: row.residentBytes,
    virtualBytes: row.virtualBytes,
    ...(row.cpuPercent !== undefined ? { cpuPercent: metric(row.cpuPercent)! } : {}),
  }));
  const swapTotal = sample.swapTotalBytes;
  const swapFree = sample.swapFreeBytes;
  const partial = !root || interfaces.length === 0 || processRows.length === 0;
  const unavailable: MonitorMetric = { value: 0, status: "unavailable", sampledAtMs };
  return {
    subscriptionId: 0,
    epoch: 0,
    sequence,
    baseline: sequence === 1,
    sampledAtMs,
    hostname: sample.hostname ?? "Remote host",
    osName,
    osVersion: "",
    architecture: sample.architecture ?? "",
    ...(sample.kernel ? { kernelVersion: sample.kernel } : {}),
    ...optionalMetric("cpuPercent", busyPercent(previous.cpu, sample.cpu)),
    perCorePercent,
    ...optionalMetric("logicalCores", previous.cores.length || undefined),
    memoryTotalBytes: metric(total)!,
    memoryAvailableBytes: metric(available)!,
    memoryUsedBytes: metric(Math.max(0, total - available))!,
    ...optionalMetric("swapTotalBytes", swapTotal),
    ...optionalMetric("swapFreeBytes", swapFree),
    ...optionalMetric(
      "swapUsedBytes",
      swapTotal !== undefined && swapFree !== undefined
        ? Math.max(0, swapTotal - swapFree)
        : undefined,
    ),
    ...optionalMetric("uptimeSeconds", sample.uptimeSeconds),
    diskCapacityBytes: metric(root?.totalBytes.value) ?? unavailable,
    networkReceivedBytesPerSecond: unavailable,
    networkTransmittedBytesPerSecond: unavailable,
    disks,
    interfaces,
    processRows,
    processRowsTruncated: sample.processesTruncated,
    temperaturesCelsius: sample.temperatures.map((item) => ({
      name: item.name,
      metric: ready(item.celsius),
    })),
    processStatus: processRows.length ? "ready" : "unavailable",
    summaryStatus: partial ? "partial" : "ready",
    perCoreTruncated: previous.cores.length >= CORE_LIMIT,
    disksTruncated: sample.filesystemsTruncated,
    interfacesTruncated: sample.interfacesTruncated,
    sensorsTruncated: false,
  };
}
