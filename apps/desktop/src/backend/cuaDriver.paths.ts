import * as FS from "node:fs";
import * as Path from "node:path";

import { CUA_DRIVER_VERSION, type CuaDriverKnownVersion } from "@bigbud/shared/cua-driver/release";
import { CUA_DRIVER_REVIEWED_VERSIONS } from "@bigbud/shared/cua-driver/runtimeProfile";

export function binaryName(): string {
  return process.platform === "win32" ? "cua-driver.exe" : "cua-driver";
}

export function resolveManagedPaths(baseDir: string) {
  const rootDir = Path.join(baseDir, "runtime", "cua-driver");
  const homeDir = Path.join(rootDir, "home");
  const downloadDir = Path.join(rootDir, "downloads");
  const versionsDir = Path.join(rootDir, "versions");
  return {
    rootDir,
    homeDir,
    releaseHomesDir: Path.join(rootDir, "homes"),
    downloadDir,
    versionsDir,
    activePath: Path.join(rootDir, "active.json"),
    transactionPath: Path.join(rootDir, "install-transaction.json"),
    lockPath: Path.join(rootDir, "install.lock"),
    previousPath: Path.join(rootDir, "previous.json"),
    policyPath: Path.join(rootDir, "policy", "bigbud.yaml"),
    legacyBinaryPath: Path.join(rootDir, "bin", binaryName()),
  };
}

function ensurePrivateDirectory(directory: string): void {
  FS.mkdirSync(directory, { recursive: true, mode: 0o700 });
  FS.chmodSync(directory, 0o700);
}

/**
 * bigbud's private Driver state home (`BIGBUD_CUA_STATE_HOME`), created 0700 on
 * every use so an earlier default-mode creation is tightened too. Every Driver
 * child launched for `baseDir` (daemon, status polls, manifest validation,
 * activation helpers) must carry it.
 *
 * Reviewed releases (and runtimes with no verified release) keep the shared legacy home.
 * Any other verified release gets its own `homes/<version>` directory, so a candidate
 * never writes state or config its rollback runtime would later read.
 */
export function resolvePrivateStateHome(baseDir: string, version: string | null = null): string {
  const managed = resolveManagedPaths(baseDir);
  if (version === null || CUA_DRIVER_REVIEWED_VERSIONS.has(version)) {
    ensurePrivateDirectory(managed.homeDir);
    return managed.homeDir;
  }
  if (!/^\d+\.\d+\.\d+$/.test(version)) {
    throw new Error(`Computer Use runtime version "${version}" is not a release number.`);
  }
  ensurePrivateDirectory(managed.releaseHomesDir);
  const releaseHome = Path.join(managed.releaseHomesDir, version);
  ensurePrivateDirectory(releaseHome);
  return releaseHome;
}

/** `version` names the generation directory; it defaults to the static pin. */
export function resolveManagedVersionPaths(
  baseDir: string,
  generation = "current",
  version: CuaDriverKnownVersion = CUA_DRIVER_VERSION,
): {
  readonly rootDir: string;
  readonly binDir: string;
  readonly binaryPath: string;
  readonly appPath: string;
  readonly policyPath: string;
  readonly installManifestPath: string;
} {
  const managed = resolveManagedPaths(baseDir);
  const platform = process.platform === "win32" ? "win32" : process.platform;
  const rootDir = Path.join(
    managed.versionsDir,
    `${version}-${platform}-${process.arch}-${generation}`,
  );
  const binDir = Path.join(rootDir, "bin");
  return {
    rootDir,
    binDir,
    binaryPath: Path.join(binDir, binaryName()),
    appPath: Path.join(rootDir, "CuaDriver.app"),
    policyPath: Path.join(rootDir, "policy", "bigbud.yaml"),
    installManifestPath: Path.join(rootDir, "install-manifest.json"),
  };
}
