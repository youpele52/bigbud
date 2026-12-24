import * as FS from "node:fs";
import * as Path from "node:path";

import { app } from "electron";
import {
  CUA_DRIVER_POLICY_SHA256,
  CUA_DRIVER_POLICY_VERSION,
  CUA_DRIVER_POLICY_YAML,
} from "@bigbud/shared/cua-driver/policy";
import {
  cuaDriverReleaseProfile,
  findCuaDriverReleaseProfile,
  type CuaDriverReleaseProfile,
} from "@bigbud/shared/cua-driver/policyProfile";
import { CUA_DRIVER_REVIEWED_VERSIONS } from "@bigbud/shared/cua-driver/runtimeProfile";
import { CUA_DRIVER_VERSION, type CuaDriverKnownVersion } from "@bigbud/shared/cua-driver/release";
import type { DesktopComputerUseRuntimeSource } from "@bigbud/contracts";

import { writeFileAtomically } from "./cuaDriver.atomicFile";
import { validateCuaDriverPolicy } from "./cuaDriver.manifest";
import { binaryName, resolveManagedPaths } from "./cuaDriver.paths";

/**
 * Runtime selection: bundled (packaged only) -> `active.json` ->
 * `previous.json` -> legacy `bin/` -> `PATH` (dev only) -> missing.
 */
function resolveBundledBinaryPath(): string | null {
  if (!app.isPackaged) {
    return null;
  }

  const candidates = [
    process.platform === "darwin"
      ? Path.join(
          process.resourcesPath,
          "server",
          "cua-driver",
          "CuaDriver.app",
          "Contents",
          "MacOS",
          "cua-driver",
        )
      : null,
    Path.join(process.resourcesPath, "server", "cua-driver", "bin", binaryName()),
  ];

  for (const candidate of candidates) {
    if (candidate && FS.existsSync(candidate)) {
      return candidate;
    }
  }

  return null;
}

function resolveBundledPolicyPath(): string | null {
  if (!app.isPackaged) return null;
  const policyPath = Path.join(
    process.resourcesPath,
    "server",
    "cua-driver",
    "policy",
    "bigbud.yaml",
  );
  try {
    validateCuaDriverPolicy(policyPath, cuaDriverReleaseProfile(CUA_DRIVER_VERSION).policy.sha256);
    return policyPath;
  } catch {
    return null;
  }
}

function ensureCanonicalPolicy(policyPath: string): string {
  try {
    validateCuaDriverPolicy(policyPath);
    return policyPath;
  } catch {
    writeFileAtomically(policyPath, CUA_DRIVER_POLICY_YAML, 0o600);
    validateCuaDriverPolicy(policyPath);
    return policyPath;
  }
}

export interface ResolvedComputerUseRuntime {
  readonly source: DesktopComputerUseRuntimeSource;
  readonly binaryPath: string | null;
  readonly policyPath: string | null;
  /** Known Driver version (bundled, or recorded by the installer); `null` when unknown. */
  readonly version: string | null;
  /**
   * The supported release that install metadata names (the bundled pin or a managed pointer),
   * which selects the release profile. `null` keeps the runtime on the strict policy v1 path,
   * including a recorded version bigbud has no profile for.
   */
  readonly verifiedVersion: CuaDriverKnownVersion | null;
}

/**
 * The Driver version an activation pointer refers to: `runtimeVersion` on the
 * pointer (written since the lean upgrade), else the version directory's
 * `install-manifest.json`. `null` when neither is readable (unknown).
 */
export function readPointerRuntimeVersion(pointer: Record<string, unknown>): string | null {
  if (typeof pointer.runtimeVersion === "string") return pointer.runtimeVersion;
  if (typeof pointer.versionPath !== "string") return null;
  try {
    const manifest = JSON.parse(
      FS.readFileSync(Path.join(pointer.versionPath, "install-manifest.json"), "utf8"),
    ) as Record<string, unknown>;
    return typeof manifest.runtimeVersion === "string" ? manifest.runtimeVersion : null;
  } catch {
    return null;
  }
}

function isContainedIn(parent: string, candidate: string): boolean {
  const relative = Path.relative(parent, candidate);
  return relative !== "" && !relative.startsWith("..") && !Path.isAbsolute(relative);
}

/** The install manifest, `undefined` when absent, `null` when unreadable or not an object. */
function readInstallManifest(versionPath: string): Record<string, unknown> | null | undefined {
  const manifestPath = Path.join(versionPath, "install-manifest.json");
  if (!FS.existsSync(manifestPath)) return undefined;
  return readPointerFile(manifestPath);
}

/**
 * A recorded manifest must agree with the pointer on every field it records. Reviewed
 * releases may predate the manifest; any other supported release must have one.
 */
function manifestAgrees(
  manifest: Record<string, unknown> | null | undefined,
  pointer: Record<string, unknown>,
  runtimeVersion: string | null,
  release: CuaDriverReleaseProfile | null,
): boolean {
  if (manifest === null) return false;
  if (manifest === undefined) {
    return release === null || CUA_DRIVER_REVIEWED_VERSIONS.has(release.version);
  }
  if (manifest.runtimeVersion !== undefined && manifest.runtimeVersion !== runtimeVersion) {
    return false;
  }
  return (["binaryPath", "policyPath", "policyVersion", "policySha256"] as const).every(
    (key) => manifest[key] === undefined || manifest[key] === pointer[key],
  );
}

/**
 * Resolve one activation pointer by installation integrity, not release number. The
 * generation directory must be a real directory inside `versionsDir`, its binary and
 * policy must resolve (after symlinks) inside it, its install manifest must agree with the
 * pointer (and exist for any non-reviewed release), and the policy must be the exact pair its supported release
 * allows; an unrecorded or unsupported release keeps policy v1, never a wider one. These
 * checks hold even when pointer metadata claims a known version. Manifest and live MCP
 * compatibility are checked before the runtime becomes ready. `null` when unusable.
 */
export function resolveManagedPointer(
  pointer: Record<string, unknown>,
  versionsDir: string,
): ResolvedComputerUseRuntime | null {
  try {
    const { versionPath, binaryPath, policyPath } = pointer;
    if (
      typeof versionPath !== "string" ||
      typeof binaryPath !== "string" ||
      typeof policyPath !== "string"
    ) {
      return null;
    }
    const realVersions = FS.realpathSync(versionsDir);
    const realVersion = FS.realpathSync(versionPath);
    if (!FS.lstatSync(versionPath).isDirectory() || !isContainedIn(realVersions, realVersion)) {
      return null;
    }
    if (
      !isContainedIn(realVersion, FS.realpathSync(binaryPath)) ||
      !isContainedIn(realVersion, FS.realpathSync(policyPath)) ||
      !FS.statSync(binaryPath).isFile()
    ) {
      return null;
    }
    const runtimeVersion = readPointerRuntimeVersion(pointer);
    const release = runtimeVersion === null ? null : findCuaDriverReleaseProfile(runtimeVersion);
    if (!manifestAgrees(readInstallManifest(versionPath), pointer, runtimeVersion, release)) {
      return null;
    }
    if (release && !Path.basename(versionPath).startsWith(`${release.version}-`)) return null;
    const policy = release?.policy ?? {
      version: CUA_DRIVER_POLICY_VERSION,
      sha256: CUA_DRIVER_POLICY_SHA256,
    };
    if (pointer.policyVersion !== policy.version || pointer.policySha256 !== policy.sha256) {
      return null;
    }
    validateCuaDriverPolicy(policyPath, policy.sha256);
    return {
      source: "managed",
      binaryPath,
      policyPath,
      version: runtimeVersion,
      verifiedVersion: release?.version ?? null,
    };
  } catch {
    return null;
  }
}

/** Parse a pointer file; `null` when absent or not a JSON object. */
export function readPointerFile(pointerPath: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(FS.readFileSync(pointerPath, "utf8"));
    return value !== null && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function readActivatedRuntime(
  pointerPath: string,
  versionsDir: string,
): ResolvedComputerUseRuntime | null {
  const pointer = readPointerFile(pointerPath);
  return pointer ? resolveManagedPointer(pointer, versionsDir) : null;
}

function resolveSystemBinaryPath(): string | null {
  if (app.isPackaged && process.env.BIGBUD_CUA_ALLOW_SYSTEM_DRIVER !== "1") {
    return null;
  }
  const rawPath = process.env.PATH;
  if (!rawPath) {
    return null;
  }

  const directories = rawPath.split(Path.delimiter).filter(Boolean);
  const extensions =
    process.platform === "win32"
      ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT")
          .split(";")
          .filter(Boolean)
          .map((value) => value.toLowerCase())
      : [""];
  const name = binaryName();

  for (const directory of directories) {
    if (process.platform === "win32") {
      const lowerName = name.toLowerCase();
      const hasExtension = extensions.some((extension) => lowerName.endsWith(extension));
      const candidates = hasExtension
        ? [Path.join(directory, name)]
        : extensions.map((extension) => Path.join(directory, `${name}${extension.toLowerCase()}`));

      for (const candidate of candidates) {
        if (FS.existsSync(candidate)) {
          return candidate;
        }
      }
      continue;
    }

    const candidate = Path.join(directory, name);
    if (FS.existsSync(candidate)) {
      return candidate;
    }
  }

  return null;
}

export function resolveComputerUseRuntime(baseDir: string): ResolvedComputerUseRuntime {
  const bundledBinaryPath = resolveBundledBinaryPath();
  const bundledPolicyPath = resolveBundledPolicyPath();
  if (bundledBinaryPath && bundledPolicyPath) {
    return {
      source: "bundled",
      binaryPath: bundledBinaryPath,
      policyPath: bundledPolicyPath,
      version: CUA_DRIVER_VERSION,
      verifiedVersion: CUA_DRIVER_VERSION,
    };
  }

  const managedPaths = resolveManagedPaths(baseDir);
  const activated = readActivatedRuntime(managedPaths.activePath, managedPaths.versionsDir);
  if (activated) return activated;
  const previous = readActivatedRuntime(managedPaths.previousPath, managedPaths.versionsDir);
  if (previous) return previous;
  if (FS.existsSync(managedPaths.legacyBinaryPath)) {
    return {
      source: "managed",
      binaryPath: managedPaths.legacyBinaryPath,
      policyPath: ensureCanonicalPolicy(managedPaths.policyPath),
      version: null,
      verifiedVersion: null,
    };
  }

  const systemBinaryPath = resolveSystemBinaryPath();
  if (systemBinaryPath) {
    return {
      source: "system",
      binaryPath: systemBinaryPath,
      policyPath: ensureCanonicalPolicy(managedPaths.policyPath),
      version: null,
      verifiedVersion: null,
    };
  }

  return {
    source: "missing",
    binaryPath: null,
    policyPath: null,
    version: null,
    verifiedVersion: null,
  };
}
