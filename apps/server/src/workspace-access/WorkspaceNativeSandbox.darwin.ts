import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from "node:fs";
import { relative, sep } from "node:path";
import { resolveCommandPath } from "../utils/commandPath.ts";
import type { WorkspaceNativeSandboxPlatform } from "./WorkspaceNativeSandbox.ts";

// Mach-O CPU types the Seatbelt pin accepts, keyed by `process.arch`. A binary must match
// the backend's own architecture: an arm64 backend never runs an x64 binary under Rosetta.
const machOCpuTypes: Partial<Record<string, number>> = {
  arm64: 0x0100000c,
  x64: 0x01000007,
};

// Architectures whose private runtimes passed the real-provider qualification. Intel is
// pinned but stays refused until the macOS Intel qualification job passes (phase M).
const qualifiedDarwinArches = new Set(["arm64"]);

/** Whether the executable pin supports this macOS architecture (qualified or not yet). */
export const darwinPinnedArch = (arch: string) => machOCpuTypes[arch] !== undefined;

export function nativeExecutable(path: string, project: string, arch: string = process.arch) {
  const cpuType = machOCpuTypes[arch];
  if (cpuType === undefined) return;
  const executable = resolveCommandPath(path);
  if (!executable) return;
  const file = realpathSync(executable);
  if (!relative(project, file).startsWith(`..${sep}`)) return;
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (
      !stat.isFile() ||
      (stat.uid !== 0 && stat.uid !== process.getuid?.()) ||
      (stat.mode & 0o022) !== 0
    )
      return;
    // Thin 64-bit Mach-O executable for this architecture. The actual provider version
    // and sandbox are checked separately over the spawned process's own stdio.
    const header = Buffer.alloc(16);
    if (
      readSync(fd, header) === header.length &&
      header.readUInt32LE(0) === 0xfeedfacf &&
      header.readUInt32LE(4) === cpuType &&
      header.readUInt32LE(12) === 2
    )
      return file;
  } finally {
    closeSync(fd);
  }
}

export function privateProfile(port?: string, executableMap = false) {
  if (port !== undefined && (!/^[1-9]\d{0,4}$/u.test(port) || Number(port) > 65535))
    throw new Error("Invalid isolated provider port");
  return `(version 1)
(deny default)
(import "system.sb")
(deny process-fork)
(allow process-exec (literal (param "BIN")))
(deny process-exec (require-not (literal (param "BIN"))))
(allow file-read-metadata file-test-existence
  (path-ancestors (param "BIN")) (path-ancestors (param "STATE")))
(allow file-read*${executableMap ? " file-map-executable" : ""} (literal (param "BIN")))
(allow file-read* file-write* (subpath (param "STATE")))
${port ? `(allow network-outbound (remote tcp "localhost:${port}"))` : "(deny network-outbound)"}`;
}

export const DARWIN_SANDBOX = "/usr/bin/sandbox-exec";

/**
 * The Seatbelt wrapping every private provider launch used before the platform
 * contract existed, unchanged: the program and its state folder are profile
 * parameters and the program's arguments follow it.
 */
export function darwinPrivateLaunch(request: {
  readonly binary: string;
  readonly state: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly port?: string | undefined;
  readonly executableMap?: boolean | undefined;
}) {
  const { binary, state } = request;
  return {
    command: DARWIN_SANDBOX,
    args: [
      "-D",
      `BIN=${binary}`,
      "-D",
      `STATE=${state}`,
      "-p",
      privateProfile(request.port, request.executableMap ?? false),
      binary,
      ...request.args,
    ],
    env: { ...request.env },
    cwd: state,
    release: async () => {},
  };
}

// The Seatbelt profile is architecture-neutral; the executable pin knows arm64 and x64.
export const darwinNativeSandbox: WorkspaceNativeSandboxPlatform = {
  platform: "darwin",
  isolationSupport: (arch) =>
    qualifiedDarwinArches.has(arch)
      ? { supported: true }
      : {
          supported: false,
          reason: "platform-unsupported",
          detail: darwinPinnedArch(arch)
            ? `Workspace isolation on ${arch} macOS awaits its qualification run (phase M).`
            : `Workspace isolation is not available on ${arch} macOS.`,
        },
  ownerAttestation: { supported: true },
  verificationParser: ({ arch, releaseName, versions, env }) =>
    qualifiedDarwinArches.has(arch) &&
    releaseName === "node" &&
    !(versions.electron && (versions.electron !== "40.6.0" || env.ELECTRON_RUN_AS_NODE !== "1")) &&
    !versions.bun &&
    Number(versions.node.split(".")[0]) >= 24,
};
