import type { SshSystemStatusSample } from "./sshOwnerClient.codec.systemStatus.ts";

type Overrides = {
  readonly [K in keyof SshSystemStatusSample]?: SshSystemStatusSample[K] | undefined;
};

/**
 * A typed owner sample as the Rust owner parses its recipe (Reply 101). An
 * override of `undefined` removes that optional field.
 */
export function linuxSystemStatusSample(overrides: Overrides = {}): SshSystemStatusSample {
  const sample: Record<string, unknown> = {
    osName: "Linux",
    hostname: "vps-1",
    architecture: "x86_64",
    kernel: "6.1.0",
    cpu: { total: 1000, idle: 800 },
    cores: [{ name: "cpu0", counters: { total: 500, idle: 400 } }],
    memoryTotalBytes: 4096 * 1024,
    memoryAvailableBytes: 1024 * 1024,
    swapTotalBytes: 2048 * 1024,
    swapFreeBytes: 1536 * 1024,
    uptimeSeconds: 1234.5,
    filesystems: [
      {
        filesystem: "/dev/vda1",
        mount: "/",
        totalBytes: 10_000 * 1024,
        usedBytes: 2000 * 1024,
        freeBytes: 8000 * 1024,
      },
    ],
    filesystemsTruncated: false,
    interfaces: [{ name: "eth0", receivedBytes: 1024, transmittedBytes: 2048 }],
    interfacesTruncated: false,
    processes: [
      {
        pid: 1,
        parentPid: 0,
        name: "init",
        residentBytes: 1024 * 1024,
        virtualBytes: 2048 * 1024,
        status: "S",
        elapsedSeconds: 1200,
      },
    ],
    processesTruncated: false,
    temperatures: [{ name: "/sys/class/thermal/thermal_zone0/temp", celsius: 42 }],
  };
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete sample[key];
    else sample[key] = value;
  }
  return sample as unknown as SshSystemStatusSample;
}
