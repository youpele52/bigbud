import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const APP_DISPLAY_NAME = "bigbud";
// Never the installed app's ID: macOS ties each grant to one signature per ID, so a grant given
// to this ad-hoc signed copy would lock the installed app out.
const LOCAL_APP_BUNDLE_ID = "ai.bigbud.desktop.local";
const DEV_APP_BUNDLE_ID = "ai.bigbud.desktop.dev";
const LAUNCHER_VERSION = 4;

const __dirname = dirname(fileURLToPath(import.meta.url));
export const desktopDir = resolve(__dirname, "..");

function setPlistString(plistPath, key, value) {
  const replaceResult = spawnSync("plutil", ["-replace", key, "-string", value, plistPath], {
    encoding: "utf8",
  });
  if (replaceResult.status === 0) {
    return;
  }

  const insertResult = spawnSync("plutil", ["-insert", key, "-string", value, plistPath], {
    encoding: "utf8",
  });
  if (insertResult.status === 0) {
    return;
  }

  const details = [replaceResult.stderr, insertResult.stderr].filter(Boolean).join("\n");
  throw new Error(`Failed to update plist key "${key}" at ${plistPath}: ${details}`.trim());
}

function setPlistBoolean(plistPath, key, value) {
  const replaceResult = spawnSync("plutil", ["-replace", key, "-bool", String(value), plistPath], {
    encoding: "utf8",
  });
  if (replaceResult.status === 0) {
    return;
  }

  const insertResult = spawnSync("plutil", ["-insert", key, "-bool", String(value), plistPath], {
    encoding: "utf8",
  });
  if (insertResult.status === 0) {
    return;
  }

  const details = [replaceResult.stderr, insertResult.stderr].filter(Boolean).join("\n");
  throw new Error(`Failed to update plist key "${key}" at ${plistPath}: ${details}`.trim());
}

function patchMainBundleInfoPlist(appBundlePath, iconPath, appBundleId) {
  const infoPlistPath = join(appBundlePath, "Contents", "Info.plist");
  setPlistString(infoPlistPath, "CFBundleDisplayName", APP_DISPLAY_NAME);
  setPlistString(infoPlistPath, "CFBundleName", APP_DISPLAY_NAME);
  setPlistString(infoPlistPath, "CFBundleIdentifier", appBundleId);
  setPlistString(infoPlistPath, "CFBundleIconFile", "icon.icns");
  setPlistBoolean(infoPlistPath, "LSUIElement", false);
  setPlistBoolean(infoPlistPath, "LSBackgroundOnly", false);

  const resourcesDir = join(appBundlePath, "Contents", "Resources");
  copyFileSync(iconPath, join(resourcesDir, "icon.icns"));
  copyFileSync(iconPath, join(resourcesDir, "electron.icns"));
}

function patchHelperBundleInfoPlists(appBundlePath, appBundleId) {
  const frameworksDir = join(appBundlePath, "Contents", "Frameworks");
  if (!existsSync(frameworksDir)) {
    return;
  }

  for (const entry of readdirSync(frameworksDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.endsWith(".app")) {
      continue;
    }
    if (!entry.name.startsWith("Electron Helper")) {
      continue;
    }

    const helperPlistPath = join(frameworksDir, entry.name, "Contents", "Info.plist");
    if (!existsSync(helperPlistPath)) {
      continue;
    }

    const suffix = entry.name.replace("Electron Helper", "").replace(".app", "").trim();
    const helperName = suffix
      ? `${APP_DISPLAY_NAME} Helper ${suffix}`
      : `${APP_DISPLAY_NAME} Helper`;
    const helperIdSuffix = suffix.replace(/[()]/g, "").trim().toLowerCase().replace(/\s+/g, "-");
    const helperBundleId = helperIdSuffix
      ? `${appBundleId}.helper.${helperIdSuffix}`
      : `${appBundleId}.helper`;

    setPlistString(helperPlistPath, "CFBundleDisplayName", helperName);
    setPlistString(helperPlistPath, "CFBundleName", helperName);
    setPlistString(helperPlistPath, "CFBundleIdentifier", helperBundleId);
  }
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function runIconCommand(command, args) {
  const result = spawnSync(command, args, { encoding: "utf8" });
  if (result.status === 0) {
    return;
  }

  throw new Error(
    `Failed to run ${command} ${args.join(" ")}: ${result.stderr || result.stdout || "unknown error"}`.trim(),
  );
}

function generateMacIconSetFromPng(sourcePngPath, targetIcnsPath, runtimeDir) {
  const iconsetDir = join(runtimeDir, "icon.iconset");
  rmSync(iconsetDir, { recursive: true, force: true });
  mkdirSync(iconsetDir, { recursive: true });

  const iconSizes = [16, 32, 128, 256, 512];
  for (const size of iconSizes) {
    runIconCommand("sips", [
      "-z",
      String(size),
      String(size),
      sourcePngPath,
      "--out",
      join(iconsetDir, `icon_${size}x${size}.png`),
    ]);

    const retinaSize = size * 2;
    runIconCommand("sips", [
      "-z",
      String(retinaSize),
      String(retinaSize),
      sourcePngPath,
      "--out",
      join(iconsetDir, `icon_${size}x${size}@2x.png`),
    ]);
  }

  runIconCommand("iconutil", ["-c", "icns", iconsetDir, "-o", targetIcnsPath]);
}

function resolveMacLauncherIcon(isDevelopment, runtimeDir) {
  if (!isDevelopment) {
    return join(desktopDir, "resources", "icon.icns");
  }

  const developmentIconSource = resolve(desktopDir, "../../assets/dev/blueprint-macos-1024.png");
  const generatedDevelopmentIconPath = join(runtimeDir, "icon-dev.icns");
  // Regenerate only when the source changes: a fresh icon mtime invalidates the launcher
  // metadata, which re-signs the ad-hoc dev bundle and drops its macOS TCC grants.
  if (
    !existsSync(generatedDevelopmentIconPath) ||
    statSync(developmentIconSource).mtimeMs > statSync(generatedDevelopmentIconPath).mtimeMs
  ) {
    generateMacIconSetFromPng(developmentIconSource, generatedDevelopmentIconPath, runtimeDir);
  }
  return generatedDevelopmentIconPath;
}

function buildMacLauncher(electronBinaryPath, isDevelopment = false) {
  const sourceAppBundlePath = resolve(electronBinaryPath, "../../..");
  const runtimeDir = join(desktopDir, ".electron-runtime");
  const targetAppBundlePath = join(
    runtimeDir,
    isDevelopment ? `${APP_DISPLAY_NAME}-dev.app` : `${APP_DISPLAY_NAME}.app`,
  );
  const targetBinaryPath = join(targetAppBundlePath, "Contents", "MacOS", "Electron");
  // Separate files: sharing one made each build re-sign the other's app, dropping its macOS grants.
  const metadataPath = join(runtimeDir, isDevelopment ? "metadata.json" : "metadata-local.json");
  const iconPath = resolveMacLauncherIcon(isDevelopment, runtimeDir);
  const appBundleId = isDevelopment ? DEV_APP_BUNDLE_ID : LOCAL_APP_BUNDLE_ID;

  mkdirSync(runtimeDir, { recursive: true });
  // Remove legacy app bundles from previous naming schemes.
  for (const legacyAppName of [
    "T3 Code (Dev).app",
    "T3 Code (Alpha).app",
    "bigbud (Dev).app",
    "bigbud (Beta).app",
  ]) {
    rmSync(join(runtimeDir, legacyAppName), { recursive: true, force: true });
  }

  const expectedMetadata = {
    launcherVersion: LAUNCHER_VERSION,
    isDevelopment,
    sourceAppBundlePath,
    sourceAppMtimeMs: statSync(sourceAppBundlePath).mtimeMs,
    iconMtimeMs: statSync(iconPath).mtimeMs,
  };

  const currentMetadata = readJson(metadataPath);
  if (
    existsSync(targetBinaryPath) &&
    currentMetadata &&
    JSON.stringify(currentMetadata) === JSON.stringify(expectedMetadata)
  ) {
    return targetBinaryPath;
  }

  rmSync(targetAppBundlePath, { recursive: true, force: true });
  // Frameworks need their relative symlinks; absolute ones make codesign reject the copy.
  cpSync(sourceAppBundlePath, targetAppBundlePath, { recursive: true, verbatimSymlinks: true });
  patchMainBundleInfoPlist(targetAppBundlePath, iconPath, appBundleId);
  patchHelperBundleInfoPlists(targetAppBundlePath, appBundleId);
  runIconCommand("codesign", ["--force", "--deep", "--sign", "-", targetAppBundlePath]);
  writeFileSync(metadataPath, `${JSON.stringify(expectedMetadata, null, 2)}\n`);

  return targetBinaryPath;
}

export function resolveElectronPath(isDevelopment = false) {
  const require = createRequire(import.meta.url);
  const electronBinaryPath = require("electron");

  if (process.platform !== "darwin") {
    return electronBinaryPath;
  }

  return buildMacLauncher(electronBinaryPath, isDevelopment);
}
