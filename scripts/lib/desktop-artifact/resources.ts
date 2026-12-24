import { appIcons, appIconAsset, type AppIcon } from "@bigbud/shared/appIcon";
import { Effect, FileSystem, Path } from "effect";
import { join } from "node:path";
import { ChildProcess } from "effect/process";

import type { DesktopReleaseIdentity } from "@bigbud/shared/desktopReleaseIdentity";
import { findDesktopSshOwnerTarget, sshOwnerServerRelativePath } from "../packaged-ssh-owner.ts";
import { resolveCatalogDependencies } from "../resolve-catalog.ts";
import {
  BuildScriptError,
  RepoRoot,
  ProductionLinuxIconSource,
  ProductionMacIconSource,
  ProductionWindowsIconSource,
  commandOutputOptions,
  runCommand,
  type BuildArch,
  type BuildPlatform,
} from "./shared.ts";

const DESKTOP_PACKAGED_APP_FILES = [
  "package.json",
  "apps/desktop/dist-electron/**",
  "apps/desktop/resources/**",
  "apps/desktop/prod-resources/**",
  "apps/desktop/native/**",
] as const;

export const DESKTOP_NSIS_INCLUDE = "apps/desktop/installer/installer.nsh";

function generateMacIconSet(
  sourcePng: string,
  targetIcns: string,
  tmpRoot: string,
  path: Path.Path,
  verbose: boolean,
) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const iconsetDir = path.join(tmpRoot, "icon.iconset");
    yield* fs.makeDirectory(iconsetDir, { recursive: true });

    const iconSizes = [16, 32, 128, 256, 512] as const;
    for (const size of iconSizes) {
      yield* runCommand(
        ChildProcess.make({
          ...commandOutputOptions(verbose),
        })`sips -z ${size} ${size} ${sourcePng} --out ${path.join(iconsetDir, `icon_${size}x${size}.png`)}`,
      );

      const retinaSize = size * 2;
      yield* runCommand(
        ChildProcess.make({
          ...commandOutputOptions(verbose),
        })`sips -z ${retinaSize} ${retinaSize} ${sourcePng} --out ${path.join(iconsetDir, `icon_${size}x${size}@2x.png`)}`,
      );
    }

    yield* runCommand(
      ChildProcess.make({
        ...commandOutputOptions(verbose),
      })`iconutil -c icns ${iconsetDir} -o ${targetIcns}`,
    );
  });
}

function stageMacIcons(stageResourcesDir: string, verbose: boolean) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const iconSource = yield* ProductionMacIconSource;
    if (!(yield* fs.exists(iconSource))) {
      return yield* new BuildScriptError({
        message: `Production icon source is missing at ${iconSource}`,
      });
    }

    const tmpRoot = yield* fs.makeTempDirectoryScoped({ prefix: "bigbud-icon-build-" });
    const iconPngPath = path.join(stageResourcesDir, "icon.png");
    const iconIcnsPath = path.join(stageResourcesDir, "icon.icns");

    yield* runCommand(
      ChildProcess.make({
        ...commandOutputOptions(verbose),
      })`sips -z 512 512 ${iconSource} --out ${iconPngPath}`,
    );

    yield* generateMacIconSet(iconSource, iconIcnsPath, tmpRoot, path, verbose);
  });
}

function stageLinuxIcons(stageResourcesDir: string) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const iconSource = yield* ProductionLinuxIconSource;
    if (!(yield* fs.exists(iconSource))) {
      return yield* new BuildScriptError({
        message: `Production icon source is missing at ${iconSource}`,
      });
    }

    yield* fs.copyFile(iconSource, path.join(stageResourcesDir, "icon.png"));
  });
}

function stageWindowsIcons(stageResourcesDir: string) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const iconSource = yield* ProductionWindowsIconSource;
    if (!(yield* fs.exists(iconSource))) {
      return yield* new BuildScriptError({
        message: `Production Windows icon source is missing at ${iconSource}`,
      });
    }

    yield* fs.copyFile(iconSource, path.join(stageResourcesDir, "icon.ico"));
  });
}

export function validateBundledClientAssets(clientDir: string) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const indexPath = path.join(clientDir, "index.html");
    const indexHtml = yield* fs.readFileString(indexPath);
    const refs = [...indexHtml.matchAll(/\b(?:src|href)=["']([^"']+)["']/g)]
      .map((match) => match[1])
      .filter((value): value is string => value !== undefined);
    const missing: string[] = [];

    for (const ref of refs) {
      const normalizedRef = ref.split("#")[0]?.split("?")[0] ?? "";
      if (!normalizedRef) continue;
      if (normalizedRef.startsWith("http://") || normalizedRef.startsWith("https://")) continue;
      if (normalizedRef.startsWith("data:") || normalizedRef.startsWith("mailto:")) continue;

      const ext = path.extname(normalizedRef);
      if (!ext) continue;

      const assetPath = path.join(clientDir, normalizedRef.replace(/^\/+/, ""));
      if (!(yield* fs.exists(assetPath))) {
        missing.push(normalizedRef);
      }
    }

    if (missing.length > 0) {
      const preview = missing.slice(0, 6).join(", ");
      const suffix = missing.length > 6 ? ` (+${missing.length - 6} more)` : "";
      return yield* new BuildScriptError({
        message: `Bundled client references missing files in ${indexPath}: ${preview}${suffix}. Rebuild web/server artifacts.`,
      });
    }
  });
}

export function resolveDesktopRuntimeDependencies(
  dependencies: Record<string, unknown> | undefined,
  catalog: Record<string, unknown>,
): Record<string, unknown> {
  if (!dependencies || Object.keys(dependencies).length === 0) {
    return {};
  }

  return resolveCatalogDependencies(
    Object.fromEntries(
      Object.entries(dependencies).filter(
        ([dependencyName, dependencySpec]) =>
          dependencyName !== "electron" &&
          (typeof dependencySpec !== "string" || !dependencySpec.startsWith("workspace:")),
      ),
    ),
    catalog,
    "apps/desktop",
  );
}

function resolveGitHubPublishConfig():
  | {
      readonly provider: "github";
      readonly owner: string;
      readonly repo: string;
      readonly releaseType: "release";
    }
  | undefined {
  const rawRepo =
    process.env.BIGBUD_DESKTOP_UPDATE_REPOSITORY?.trim() ||
    process.env.GITHUB_REPOSITORY?.trim() ||
    "";
  if (!rawRepo) return undefined;

  const [owner, repo, ...rest] = rawRepo.split("/");
  if (!owner || !repo || rest.length > 0) return undefined;

  return { provider: "github", owner, repo, releaseType: "release" };
}

export const createBuildConfig = Effect.fn("createBuildConfig")(
  (
    platform: typeof BuildPlatform.Type,
    arch: typeof BuildArch.Type,
    target: string,
    identity: DesktopReleaseIdentity,
    signed: boolean,
    mockUpdates: boolean,
    mockUpdateServerPort: string | undefined,
    buildResourcesDir: string,
    repoRoot: string,
  ) =>
    Effect.sync(() => {
      const buildConfig: Record<string, unknown> = {
        appId: identity.appId,
        productName: identity.productName,
        artifactName: "bigbud-${version}-${arch}.${ext}",
        directories: {
          buildResources: buildResourcesDir,
        },
        npmRebuild: false,
        extraMetadata: {
          homepage: "https://bigbud.app",
          author: {
            name: "bigbud",
            email: "dev@bigbud.app",
          },
        },
        // Keep the asar focused on the desktop shell. The backend runtime is staged
        // separately under extraResources and launched from there at runtime.
        files: [...DESKTOP_PACKAGED_APP_FILES],
        // Native .node addons cannot be loaded from inside an asar archive.
        // These packages must be unpacked to app.asar.unpacked/ at build time.
        asarUnpack: [
          "**/node_modules/node-pty/**",
          "**/node_modules/@github/copilot/prebuilds/**",
          "**/node_modules/@github/copilot/clipboard/**",
          "**/node_modules/@msgpackr-extract/**",
          "apps/desktop/native/**",
        ],
        // child_process.spawn cannot execute scripts from inside an asar archive.
        // Place the full packaged server runtime outside the asar so the backend child
        // process can be spawned with its own resolvable node_modules tree.
        extraResources: [
          {
            from: "apps/server",
            to: "server",
          },
        ],
        afterExtract: join(repoRoot, "apps/desktop/scripts/afterExtract.cjs"),
        afterPack: join(repoRoot, "apps/desktop/scripts/afterPack.cjs"),
      };

      const publishConfig = resolveGitHubPublishConfig();
      if (publishConfig) {
        buildConfig.publish = [{ ...publishConfig, channel: identity.updaterChannel }];
      } else if (mockUpdates) {
        buildConfig.publish = [
          {
            provider: "generic",
            channel: identity.updaterChannel,
            url: `http://localhost:${mockUpdateServerPort ?? 3000}`,
          },
        ];
      }

      if (platform === "mac") {
        const macConfig: Record<string, unknown> = {
          target: target === "dmg" ? [target, "zip"] : [target],
          icon: "icon.icns",
          category: "public.app-category.developer-tools",
          // The afterSign hook owns submission and ticket validation.
          notarize: false,
          extendInfo: {
            LSBackgroundOnly: false,
            LSUIElement: false,
            NSCameraUsageDescription:
              "bigbud uses your camera only when you allow a browser site to access it.",
            NSMicrophoneUsageDescription:
              "bigbud uses your microphone for voice input and browser sites you explicitly allow.",
            NSLocationWhenInUseUsageDescription:
              "bigbud shares your location only with browser sites you explicitly allow.",
            NSDocumentsFolderUsageDescription:
              "bigbud searches and opens files in Documents only when your File Access setting includes it.",
            NSDownloadsFolderUsageDescription:
              "bigbud searches and opens files in Downloads only when your File Access setting includes it.",
            NSDesktopFolderUsageDescription:
              "bigbud searches and opens files on the Desktop only when your File Access setting includes it.",
          },
        };
        // Only pass entitlements for signed builds. Ad-hoc codesign (used when
        // signing secrets are missing) fails on non-Mach-O files inside the
        // bundle (e.g. .wasm in node_modules) when entitlements are specified.
        if (signed) {
          buildConfig.forceCodeSigning = true;
          // Absolute path required: codesign changes CWD when signing nested
          // binaries (e.g. .node files), so a relative path fails to resolve.
          macConfig.entitlements = join(buildResourcesDir, "entitlements.mac.plist");
          macConfig.entitlementsInherit = join(buildResourcesDir, "entitlements.mac.plist");
          const binaries = [
            "Contents/Resources/server/workspace-agent/bin/bigbud-remote-agent",
            "Contents/Resources/server/delivery-supervisor/bin/bigbud-desktop-supervisor",
            "Contents/Resources/server/maintenance/bin/bigbud-maintenance",
            "Contents/Resources/server/delivery/bin/bigbud-delivery",
            "Contents/Resources/server/voice/bin/bigbud-voice",
            "Contents/Resources/server/voice/bin/bigbud-voice-target",
            "Contents/Resources/server/voice/bin/bigbud-voice-speech",
          ];
          const sshOwner = findDesktopSshOwnerTarget(platform, arch);
          if (sshOwner) {
            binaries.push(
              `Contents/Resources/server/${sshOwnerServerRelativePath(sshOwner.platform)}`,
            );
          }
          macConfig.binaries = binaries;
          // afterSign is a root-level electron-builder property, not mac-specific.
          buildConfig.afterSign = join(repoRoot, "apps/desktop/scripts/notarize.cjs");
        } else {
          // Explicitly disable code signing for unsigned builds. Otherwise
          // electron-builder falls back to ad-hoc signing, which fails at
          // preAutoEntitlements because there is no ElectronTeamID.
          macConfig.identity = null;
        }
        buildConfig.mac = macConfig;
        // ULFO (lzfse) instead of electron-builder's UDZO zlib-9 default, which took 6-9 minutes
        // on Intel runners. No DMG blockmap: electron-updater on macOS downloads the zip, and the
        // updater manifest keeps listing the zip (and its blockmap) from the zip target.
        buildConfig.dmg = { format: "ULFO", writeUpdateInfo: false };
      }

      if (platform === "linux") {
        buildConfig.linux = {
          target: [target],
          executableName: identity.executableName,
          icon: "icon.png",
          category: "Development",
          maintainer: "bigbud <dev@bigbud.app>",
          desktop: {
            entry: {
              StartupWMClass: identity.linuxWmClass,
            },
          },
        };
      }

      if (platform === "win") {
        buildConfig.win = {
          target: [target],
          icon: "icon.ico",
          signExts: [".exe"],
        };
        // Close every process running from the install folder (not only the
        // main exe) before the old version is uninstalled during an update.
        buildConfig.nsis = {
          include: join(repoRoot, DESKTOP_NSIS_INCLUDE),
        };
      }

      return buildConfig;
    }),
);

export const assertPlatformBuildResources = Effect.fn("assertPlatformBuildResources")(function* (
  platform: typeof BuildPlatform.Type,
  stageResourcesDir: string,
  verbose: boolean,
) {
  const root = yield* RepoRoot;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const icons = path.join(stageResourcesDir, "app-icons");
  yield* fs.makeDirectory(icons, { recursive: true });
  for (const icon of Object.keys(appIcons) as AppIcon[]) {
    yield* fs.copyFile(
      path.join(root, "assets", appIconAsset(icon)),
      path.join(icons, `${icon}.png`),
    );
  }
  if (platform === "mac") {
    yield* stageMacIcons(stageResourcesDir, verbose);
    return;
  }

  if (platform === "linux") {
    yield* stageLinuxIcons(stageResourcesDir);
    return;
  }

  if (platform === "win") {
    yield* stageWindowsIcons(stageResourcesDir);
  }
});
