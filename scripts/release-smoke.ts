import { execFileSync } from "node:child_process";
import {
  cpSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { resolveReleaseMetadata } from "./lib/release-metadata.ts";
import { copyReleaseSmokePatches } from "./lib/release-smoke.patches.ts";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// Read from the workspace definition, so a new package cannot be left out.
const workspacePatterns = (
  JSON.parse(readFileSync(resolve(repoRoot, "package.json"), "utf8")) as {
    workspaces: { packages: string[] };
  }
).workspaces.packages;
const workspaceFiles = [
  "package.json",
  "bun.lock",
  ...globSync(
    workspacePatterns.map((pattern) => `${pattern}/package.json`),
    { cwd: repoRoot },
  ).toSorted(),
];

function copyWorkspaceManifestFixture(targetRoot: string): void {
  for (const relativePath of workspaceFiles) {
    const sourcePath = resolve(repoRoot, relativePath);
    const destinationPath = resolve(targetRoot, relativePath);
    mkdirSync(dirname(destinationPath), { recursive: true });
    cpSync(sourcePath, destinationPath);
  }
  copyReleaseSmokePatches(repoRoot, targetRoot);
}

function writeMacManifestFixtures(
  targetRoot: string,
  version: string,
): { arm64Path: string; x64Path: string } {
  const { updateChannel } = resolveReleaseMetadata(version);
  const assetDirectory = resolve(targetRoot, `release-assets-${updateChannel}`);
  mkdirSync(assetDirectory, { recursive: true });

  const arm64Path = resolve(assetDirectory, `${updateChannel}-mac.yml`);
  const x64Path = resolve(assetDirectory, `${updateChannel}-mac-x64.yml`);

  writeFileSync(
    arm64Path,
    `version: ${version}
files:
  - url: bigbud-${version}-arm64.zip
    sha512: arm64zip
    size: 125621344
  - url: bigbud-${version}-arm64.dmg
    sha512: arm64dmg
    size: 131754935
path: bigbud-${version}-arm64.zip
sha512: arm64zip
releaseDate: '2026-03-08T10:32:14.587Z'
`,
  );

  writeFileSync(
    x64Path,
    `version: ${version}
files:
  - url: bigbud-${version}-x64.zip
    sha512: x64zip
    size: 132000112
  - url: bigbud-${version}-x64.dmg
    sha512: x64dmg
    size: 138148807
path: bigbud-${version}-x64.zip
sha512: x64zip
releaseDate: '2026-03-08T10:36:07.540Z'
`,
  );

  return { arm64Path, x64Path };
}

function assertContains(haystack: string, needle: string, message: string): void {
  if (!haystack.includes(needle)) {
    throw new Error(message);
  }
}

function assertOccurrenceCount(
  haystack: string,
  needle: string,
  expectedCount: number,
  message: string,
): void {
  const actualCount = haystack.split(needle).length - 1;
  if (actualCount !== expectedCount) {
    throw new Error(`${message} Expected ${expectedCount}, found ${actualCount}.`);
  }
}

const tempRoot = mkdtempSync(join(tmpdir(), "bigbud-release-smoke-"));

try {
  const releaseWorkflow = readFileSync(resolve(repoRoot, ".github/workflows/release.yml"), "utf8");
  const desktopBuildWorkflow = readFileSync(
    resolve(repoRoot, ".github/workflows/release-desktop-build.yml"),
    "utf8",
  );
  const ciWorkflow = readFileSync(resolve(repoRoot, ".github/workflows/ci.yml"), "utf8");
  assertContains(
    releaseWorkflow,
    "uses: ./.github/workflows/release-desktop-build.yml",
    "Release workflow must build desktop artifacts with the reusable desktop build workflow.",
  );
  assertContains(
    releaseWorkflow,
    "secrets: inherit",
    "Release workflow must pass signing secrets to the desktop build workflow.",
  );
  for (const credential of [
    "CSC_LINK",
    "CSC_KEY_PASSWORD",
    "APPLE_ID",
    "APPLE_APP_SPECIFIC_PASSWORD",
    "APPLE_TEAM_ID",
  ]) {
    assertContains(
      desktopBuildWorkflow,
      `secrets.${credential}`,
      `Desktop build workflow is missing ${credential}.`,
    );
  }
  assertContains(
    desktopBuildWorkflow,
    "--require-code-signature",
    "Desktop build workflow must verify the macOS sidecar signature.",
  );
  assertContains(
    desktopBuildWorkflow,
    "bun scripts/resolve-windows-signing-mode.ts",
    "Desktop build workflow must resolve Windows signing mode once.",
  );
  assertOccurrenceCount(
    desktopBuildWorkflow,
    'steps.windows_signing.outputs.signed }}" == "true"',
    4,
    "Desktop build workflow must condition Windows signing and verification on the resolved mode.",
  );
  for (const credential of ["APPLE_ID", "APPLE_APP_SPECIFIC_PASSWORD", "APPLE_TEAM_ID"]) {
    assertContains(
      desktopBuildWorkflow,
      `${credential}: \${{ matrix.platform == 'mac' && secrets.${credential} || '' }}`,
      `Desktop matrix builds must scope ${credential} to macOS.`,
    );
  }
  if (
    releaseWorkflow.includes("AZURE_TRUSTED_SIGNING") ||
    desktopBuildWorkflow.includes("AZURE_TRUSTED_SIGNING")
  ) {
    throw new Error("Release workflows must not use Azure Trusted Signing.");
  }
  if (ciWorkflow.includes("secrets.APPLE_") || ciWorkflow.includes("--signed")) {
    throw new Error("CI must remain unsigned and free of Apple signing credentials.");
  }
  const publishJobStart = releaseWorkflow.indexOf("\n  release:\n");
  if (publishJobStart < 0) throw new Error("Release workflow is missing the publish job.");
  const publishJob = releaseWorkflow.slice(publishJobStart);
  assertContains(
    publishJob,
    "bun install --frozen-lockfile --ignore-scripts",
    "Release publish job must install workspace dependencies before running release scripts.",
  );

  copyWorkspaceManifestFixture(tempRoot);

  execFileSync(
    process.execPath,
    [
      resolve(repoRoot, "scripts/update-release-package-versions.ts"),
      "9.9.9-preview.0",
      "--root",
      tempRoot,
    ],
    {
      cwd: repoRoot,
      stdio: "inherit",
    },
  );

  execFileSync("bun", ["install", "--lockfile-only", "--ignore-scripts"], {
    cwd: tempRoot,
    stdio: "inherit",
  });

  const lockfile = readFileSync(resolve(tempRoot, "bun.lock"), "utf8");
  assertContains(
    lockfile,
    `"version": "9.9.9-preview.0"`,
    "Expected bun.lock to contain the smoke version.",
  );

  for (const version of ["9.9.9", "9.9.9-beta.1", "9.9.9-preview.1", "9.9.9-nightly.20260824"]) {
    const metadata = resolveReleaseMetadata(version);
    const { arm64Path, x64Path } = writeMacManifestFixtures(tempRoot, version);
    assertContains(
      arm64Path,
      `${metadata.updateChannel}-mac.yml`,
      `Wrong manifest name for ${metadata.channel}.`,
    );
    execFileSync(
      process.execPath,
      [resolve(repoRoot, "scripts/merge-mac-update-manifests.ts"), arm64Path, x64Path],
      { cwd: repoRoot, stdio: "inherit" },
    );

    const mergedManifest = readFileSync(arm64Path, "utf8");
    assertContains(
      mergedManifest,
      `bigbud-${version}-arm64.zip`,
      `Merged ${metadata.channel} manifest is missing the arm64 asset.`,
    );
    assertContains(
      mergedManifest,
      `bigbud-${version}-x64.zip`,
      `Merged ${metadata.channel} manifest is missing the x64 asset.`,
    );
  }

  console.log("Release smoke checks passed.");
} finally {
  rmSync(tempRoot, { recursive: true, force: true });
}
