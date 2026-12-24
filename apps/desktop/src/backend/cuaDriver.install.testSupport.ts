import * as Crypto from "node:crypto";
import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";

import type { CuaDriverKnownVersion } from "@bigbud/shared/cua-driver/release";

import { resolveManagedRelease, writeManagedPolicy } from "./cuaDriver.install";
import { activeRuntimePointer, writePointer } from "./cuaDriver.install.pointers";
import type { ManagedInstallSteps } from "./cuaDriver.install.steps";
import { resolveManagedPaths, resolveManagedVersionPaths } from "./cuaDriver.paths";
import { readPointerFile, resolveManagedPointer } from "./cuaDriver.runtime";

/** Archive bytes the fake download writes; tests pin the release checksum to this digest. */
export const FAKE_ARCHIVE = "fake-archive";
export const FAKE_ARCHIVE_SHA256 = Crypto.createHash("sha256").update(FAKE_ARCHIVE).digest("hex");

const bases: string[] = [];

export function makeBase(): string {
  const base = FS.mkdtempSync(Path.join(OS.tmpdir(), "bigbud-cua-install-"));
  bases.push(base);
  return base;
}

export function removeBases(): void {
  for (const base of bases.splice(0)) FS.rmSync(base, { recursive: true, force: true });
}

/** A complete, valid installed generation of `version`, as an earlier install leaves it. */
export function seedGeneration(base: string, version: CuaDriverKnownVersion, name: string) {
  const paths = resolveManagedVersionPaths(base, name, version);
  FS.mkdirSync(paths.binDir, { recursive: true });
  FS.writeFileSync(paths.binaryPath, `binary ${version}`, { mode: 0o755 });
  writeManagedPolicy(paths.policyPath, version);
  FS.writeFileSync(paths.installManifestPath, JSON.stringify({ runtimeVersion: version }));
  return activeRuntimePointer(paths, version);
}

export function setPointers(
  base: string,
  active: Record<string, unknown> | null,
  previous: Record<string, unknown> | null,
): void {
  const managed = resolveManagedPaths(base);
  writePointer(managed.activePath, active);
  writePointer(managed.previousPath, previous);
}

export function readPointers(base: string) {
  const managed = resolveManagedPaths(base);
  return {
    active: readPointerFile(managed.activePath),
    previous: readPointerFile(managed.previousPath),
    transaction: FS.existsSync(managed.transactionPath),
  };
}

export function generationNames(base: string): string[] {
  const { versionsDir } = resolveManagedPaths(base);
  return FS.existsSync(versionsDir) ? FS.readdirSync(versionsDir).toSorted() : [];
}

/** Every pointer on disk resolves to a valid generation (no dangling references). */
export function pointersAreValid(base: string): boolean {
  const managed = resolveManagedPaths(base);
  return [managed.activePath, managed.previousPath].every((pointerPath) => {
    const pointer = readPointerFile(pointerPath);
    return pointer === null || resolveManagedPointer(pointer, managed.versionsDir) !== null;
  });
}

/** Offline steps that stage a well-formed fake release; override one to inject a failure. */
export function fakeSteps(
  base: string,
  version: CuaDriverKnownVersion,
  overrides: Partial<ManagedInstallSteps> = {},
): ManagedInstallSteps {
  const { versionsDir } = resolveManagedPaths(base);
  const { artifact } = resolveManagedRelease(version);
  return {
    download: async (_url, archivePath) => FS.writeFileSync(archivePath, FAKE_ARCHIVE),
    listMembers: async () => [artifact.binaryPath.join("/")],
    extract: async (_archivePath, extractDir) => {
      const binary = Path.join(extractDir, ...artifact.binaryPath);
      FS.mkdirSync(Path.dirname(binary), { recursive: true });
      FS.writeFileSync(binary, `binary ${version}`);
    },
    assertExecutable: () => undefined,
    verifyRuntime: async () => undefined,
    activate: async () => undefined,
    usable: async (pointer) => resolveManagedPointer(pointer, versionsDir),
    ...overrides,
  };
}
