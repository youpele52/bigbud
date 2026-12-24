import * as Crypto from "node:crypto";
import * as FS from "node:fs";
import * as Path from "node:path";

import {
  CUA_DRIVER_VERSION,
  selectCuaDriverRelease,
  type CuaDriverKnownVersion,
  type CuaDriverReleaseSelection,
} from "@bigbud/shared/cua-driver/release";
import { cuaDriverReleaseProfile } from "@bigbud/shared/cua-driver/policyProfile";

import { writeFileAtomically } from "./cuaDriver.atomicFile";
import { assertContainedTree, assertSafeArchiveMemberNames } from "./cuaDriver.install.archive";
import { activeRuntimePointer, selectRollbackPointer } from "./cuaDriver.install.pointers";
import { defaultManagedInstallSteps, type ManagedInstallSteps } from "./cuaDriver.install.steps";
import {
  cleanupUnreferencedVersions,
  commitInstallTransaction,
  readInstallTransaction,
  recoverInstallTransaction,
  rollbackInstallTransaction,
  type InstallTransaction,
} from "./cuaDriver.install.transaction";
import {
  resolveManagedPaths,
  resolveManagedVersionPaths,
  resolvePrivateStateHome,
} from "./cuaDriver.paths";
import { readPointerFile, resolveManagedPointer } from "./cuaDriver.runtime";

/** Writes the release's own policy bytes; defaults to the pinned release (v1 for 0.38.0). */
export function writeManagedPolicy(
  policyPath: string,
  version: CuaDriverKnownVersion = CUA_DRIVER_VERSION,
): void {
  writeFileAtomically(policyPath, cuaDriverReleaseProfile(version).policy.yaml, 0o600);
}

/** Production installs only the static pin; tests pass another known version. */
export function resolveManagedRelease(
  version: CuaDriverKnownVersion = CUA_DRIVER_VERSION,
): CuaDriverReleaseSelection {
  if (
    process.platform !== "darwin" &&
    process.platform !== "linux" &&
    process.platform !== "win32"
  ) {
    throw new Error(`Unsupported Computer Use runtime platform '${process.platform}'.`);
  }
  if (process.arch !== "arm64" && process.arch !== "x64") {
    throw new Error(`Unsupported Computer Use runtime architecture '${process.arch}'.`);
  }
  return selectCuaDriverRelease(version, process.platform, process.arch);
}

function verifySha256(filePath: string, expected: string): void {
  const hash = Crypto.createHash("sha256").update(FS.readFileSync(filePath)).digest("hex");
  if (hash !== expected) {
    throw new Error(`Computer Use runtime checksum mismatch for ${Path.basename(filePath)}.`);
  }
}

function installManagedBinary(sourcePath: string, destinationPath: string): void {
  const source = FS.lstatSync(sourcePath);
  if (!source.isFile()) throw new Error("Computer Use runtime binary is not a regular file.");
  FS.mkdirSync(Path.dirname(destinationPath), { recursive: true });
  FS.copyFileSync(sourcePath, destinationPath, FS.constants.COPYFILE_EXCL);
  if (process.platform !== "win32") FS.chmodSync(destinationPath, 0o755);
}

export type StagedInstallResult =
  | { readonly ok: true; readonly transaction: InstallTransaction }
  | { readonly ok: false; readonly message: string };

/**
 * Stage `version` into a fresh generation, validate it in isolation and switch pointers.
 * The caller holds the install lock. Nothing referenced is touched until the staged
 * generation passed archive, executable, manifest, policy and activation checks; any failure
 * before the switch removes only the staged generation, and a failure during the switch
 * restores the prior pointers. The committed transaction awaits the caller's hand-off check.
 */
export async function stageAndCommitManagedRuntime(input: {
  readonly baseDir: string;
  readonly hostBundleId: string;
  readonly version?: CuaDriverKnownVersion;
  readonly protectedPaths?: readonly string[];
  readonly steps?: ManagedInstallSteps;
}): Promise<StagedInstallResult> {
  const steps = input.steps ?? defaultManagedInstallSteps(input.baseDir);
  const managed = resolveManagedPaths(input.baseDir);
  const protectedPaths = input.protectedPaths ?? [];
  recoverInstallTransaction(input.baseDir);
  cleanupUnreferencedVersions(input.baseDir, protectedPaths);
  FS.rmSync(managed.downloadDir, { recursive: true, force: true });
  FS.mkdirSync(managed.downloadDir, { recursive: true, mode: 0o700 });
  const stagingDir = FS.mkdtempSync(Path.join(managed.downloadDir, "stage-"));
  let versionRoot: string | null = null;

  try {
    const release = resolveManagedRelease(input.version);
    const { artifact } = release;
    const versionPaths = resolveManagedVersionPaths(
      input.baseDir,
      Crypto.randomUUID(),
      release.version,
    );
    FS.mkdirSync(versionPaths.rootDir, { recursive: true });
    versionRoot = versionPaths.rootDir;
    const archivePath = Path.join(stagingDir, artifact.archiveName);
    const extractDir = Path.join(stagingDir, "extract");
    FS.mkdirSync(extractDir);

    await steps.download(release.url, archivePath);
    verifySha256(archivePath, artifact.sha256);
    assertSafeArchiveMemberNames(await steps.listMembers(archivePath));
    await steps.extract(archivePath, extractDir);
    assertContainedTree(extractDir);
    const binarySourcePath = Path.join(extractDir, ...artifact.binaryPath);
    if (!FS.existsSync(binarySourcePath)) {
      throw new Error(`Expected Computer Use runtime binary at ${artifact.binaryPath.join("/")}.`);
    }
    installManagedBinary(binarySourcePath, versionPaths.binaryPath);
    steps.assertExecutable(versionPaths.binaryPath);
    writeManagedPolicy(versionPaths.policyPath, release.version);
    const policy = cuaDriverReleaseProfile(release.version).policy;
    writeFileAtomically(
      versionPaths.installManifestPath,
      JSON.stringify({
        schemaVersion: "1",
        runtimeVersion: release.version,
        artifactSha256: artifact.sha256,
        binaryPath: versionPaths.binaryPath,
        policyPath: versionPaths.policyPath,
        policyVersion: policy.version,
        policySha256: policy.sha256,
      }),
    );
    if (artifact.appPath) {
      const appSourcePath = Path.join(extractDir, ...artifact.appPath);
      if (FS.existsSync(appSourcePath)) {
        FS.cpSync(appSourcePath, versionPaths.appPath, { recursive: true, verbatimSymlinks: true });
      }
    }
    assertContainedTree(versionPaths.rootDir);
    const nextActive = activeRuntimePointer(versionPaths, release.version);
    if (
      resolveManagedPointer(nextActive, managed.versionsDir)?.verifiedVersion !== release.version
    ) {
      throw new Error("Computer Use runtime generation failed its integrity check.");
    }
    await steps.verifyRuntime({
      binaryPath: versionPaths.binaryPath,
      policyPath: versionPaths.policyPath,
      expectedVersion: release.version,
      stateHome: resolvePrivateStateHome(input.baseDir, release.version),
    });
    await steps.activate({
      binaryPath: versionPaths.binaryPath,
      policyPath: versionPaths.policyPath,
      hostBundleId: input.hostBundleId,
      version: release.version,
    });
    const rollback = await selectRollbackPointer({
      active: readPointerFile(managed.activePath),
      previous: readPointerFile(managed.previousPath),
      installingVersion: release.version,
      usable: steps.usable,
    });
    const transaction = commitInstallTransaction({
      baseDir: input.baseDir,
      stagedPath: versionPaths.rootDir,
      nextActive,
      nextPrevious: rollback.write ? rollback.pointer : null,
      ...(steps.fault ? { fault: steps.fault } : {}),
    });
    return { ok: true, transaction };
  } catch (error) {
    try {
      if (readInstallTransaction(input.baseDir) !== null) {
        rollbackInstallTransaction(input.baseDir);
      }
      cleanupUnreferencedVersions(input.baseDir, protectedPaths);
    } catch {
      // A remaining record is resolved by the next install or at startup.
    }
    if (versionRoot && !FS.existsSync(managed.transactionPath)) {
      const referenced = [managed.activePath, managed.previousPath].some(
        (pointerPath) => readPointerFile(pointerPath)?.versionPath === versionRoot,
      );
      if (!referenced) FS.rmSync(versionRoot, { recursive: true, force: true });
    }
    return {
      ok: false,
      message: error instanceof Error ? error.message : "Computer Use runtime installation failed.",
    };
  } finally {
    FS.rmSync(stagingDir, { recursive: true, force: true });
  }
}
