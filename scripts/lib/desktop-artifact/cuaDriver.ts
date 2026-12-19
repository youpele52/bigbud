import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

import {
  CUA_DRIVER_REPOSITORY,
  CUA_DRIVER_VERSION,
  selectCuaDriverRelease,
} from "@bigbud/shared/cua-driver/release";
import { cuaDriverReleaseProfile } from "@bigbud/shared/cua-driver/policyProfile";
import { Effect, FileSystem, Path } from "effect";
import { ChildProcess } from "effect/process";

import {
  BuildArch,
  BuildPlatform,
  BuildScriptError,
  commandOutputOptions,
  runCommand,
} from "./shared.ts";
import { shellOptionForPlatform } from "./platform.ts";
import { downloadGitHubReleaseAsset, gitHubReleaseAssetUrl } from "../github-release-asset.ts";

/** Packages always stage the static pin; the version, tag and archive come from one selection. */
export function resolvePackagedCuaDriverRelease(
  platform: typeof BuildPlatform.Type,
  arch: typeof BuildArch.Type,
) {
  const runtimePlatform = platform === "mac" ? "darwin" : platform === "win" ? "win32" : "linux";
  return selectCuaDriverRelease(
    CUA_DRIVER_VERSION,
    runtimePlatform,
    arch === "universal" ? "arm64" : arch,
  );
}

/**
 * The policy staged beside the packaged driver: always the one its release profile requires, so
 * flipping the pin also flips the policy (a v2 release with the v1 file fails validation).
 */
export function packagedCuaDriverPolicyYaml(
  release: ReturnType<typeof resolvePackagedCuaDriverRelease>,
): string {
  return cuaDriverReleaseProfile(release.version).policy.yaml;
}

const verifySha256 = Effect.fn("verifyCuaDriverSha256")(function* (
  filePath: string,
  expected: string,
) {
  const bytes = yield* Effect.promise(() => readFile(filePath));
  const hash = createHash("sha256").update(bytes).digest("hex");
  if (hash !== expected) {
    return yield* new BuildScriptError({
      message: `Checksum mismatch for ${filePath}.`,
    });
  }
});

export const stagePackagedCuaDriverRuntime = Effect.fn("stagePackagedCuaDriverRuntime")(
  function* (input: {
    readonly stageRoot: string;
    readonly stageServerDir: string;
    readonly platform: typeof BuildPlatform.Type;
    readonly arch: typeof BuildArch.Type;
    readonly verbose: boolean;
  }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const release = resolvePackagedCuaDriverRelease(input.platform, input.arch);
    const archive = release.artifact;
    const downloadDir = path.join(input.stageRoot, "cua-driver-download");
    const extractDir = path.join(downloadDir, "extract");
    const archivePath = path.join(downloadDir, archive.archiveName);
    const assetRef = {
      repository: CUA_DRIVER_REPOSITORY,
      tag: release.tag,
      assetName: archive.archiveName,
    };

    yield* fs.makeDirectory(downloadDir, { recursive: true });
    yield* fs.makeDirectory(extractDir, { recursive: true });

    yield* Effect.tryPromise({
      try: () =>
        downloadGitHubReleaseAsset(assetRef, archivePath, {
          log: (message) => console.warn(`[cua-driver] ${message}`),
        }),
      catch: (cause) =>
        new BuildScriptError({
          message: `Failed to download ${gitHubReleaseAssetUrl(assetRef)}.`,
          cause,
        }),
    });
    yield* verifySha256(archivePath, archive.sha256);

    if (input.platform === "win") {
      yield* runCommand(
        // PowerShell runs directly: Effect 4.2 shell templates cannot interpolate values.
        ChildProcess.make(
          "powershell",
          [
            "-NoProfile",
            "-Command",
            `Expand-Archive -LiteralPath '${archive.archiveName.replaceAll("'", "''")}' -DestinationPath extract -Force`,
          ],
          { cwd: downloadDir, ...commandOutputOptions(input.verbose) },
        ),
      );
    } else {
      yield* runCommand(
        ChildProcess.make({
          cwd: downloadDir,
          ...commandOutputOptions(input.verbose),
          shell: shellOptionForPlatform(input.platform),
        })`tar -xf ${archive.archiveName} -C extract`,
      );
    }

    const binarySourcePath = path.join(extractDir, ...archive.binaryPath);
    if (!(yield* fs.exists(binarySourcePath))) {
      return yield* new BuildScriptError({
        message: `Expected packaged Cua driver binary at ${binarySourcePath}.`,
      });
    }

    const targetRootDir = path.join(input.stageServerDir, "cua-driver");
    const targetBinDir = path.join(targetRootDir, "bin");
    yield* fs.makeDirectory(targetBinDir, { recursive: true });
    yield* fs.copyFile(binarySourcePath, path.join(targetBinDir, archive.binaryName));
    const targetPolicyDir = path.join(targetRootDir, "policy");
    yield* fs.makeDirectory(targetPolicyDir, { recursive: true });
    yield* fs.writeFileString(
      path.join(targetPolicyDir, "bigbud.yaml"),
      packagedCuaDriverPolicyYaml(release),
    );

    if (archive.appPath) {
      const appSourcePath = path.join(extractDir, ...archive.appPath);
      if (yield* fs.exists(appSourcePath)) {
        yield* fs.copy(appSourcePath, path.join(targetRootDir, "CuaDriver.app"));
      }
    }
  },
);
