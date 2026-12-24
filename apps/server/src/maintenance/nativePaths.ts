import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { access, lstat, readFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

export type MaintenanceBinaryName = "bigbud-maintenance" | "bigbud-delivery";

type NativePlatform = "darwin" | "linux" | "win32";

function binaryFileName(name: MaintenanceBinaryName, platform: NodeJS.Platform): string {
  return `${name}${platform === "win32" ? ".exe" : ""}`;
}

function serverDirectory(entryUrl: string): string {
  const moduleDirectory = dirname(fileURLToPath(entryUrl));
  // The server build bundles this module into dist/bin.mjs; tests and dev use
  // src/maintenance/nativePaths.ts. Both roots are fixed relative to this module.
  return basename(moduleDirectory) === "dist"
    ? dirname(moduleDirectory)
    : resolve(moduleDirectory, "../..");
}

function packagedBinaryPath(
  serverDir: string,
  name: MaintenanceBinaryName,
  platform: NodeJS.Platform,
): string {
  const directory = name === "bigbud-maintenance" ? "maintenance" : "delivery";
  return join(serverDir, directory, "bin", binaryFileName(name, platform));
}

function standaloneBinaryPath(
  serverDir: string,
  name: MaintenanceBinaryName,
  platform: NodeJS.Platform,
): string {
  const directory = name === "bigbud-maintenance" ? "maintenance" : "delivery";
  return join(serverDir, "dist", directory, "bin", binaryFileName(name, platform));
}

export function distributionWorkerAllowed(
  name: MaintenanceBinaryName,
  desktopOwner: boolean,
  packaged: string | undefined,
  connected: boolean,
): boolean {
  return name === "bigbud-delivery" || (desktopOwner && packaged === "0" && connected);
}

async function isExecutableFile(path: string, platform: NodeJS.Platform): Promise<boolean> {
  try {
    const stat = await lstat(path);
    if (!stat.isFile()) return false;
    if (platform !== "win32") await access(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function expectedTargetTriple(platform: NativePlatform, arch: string): string | null {
  const triples: Record<NativePlatform, Record<string, string>> = {
    darwin: { arm64: "aarch64-apple-darwin", x64: "x86_64-apple-darwin" },
    linux: {
      arm64: "aarch64-unknown-linux-gnu",
      x64: "x86_64-unknown-linux-gnu",
    },
    win32: { arm64: "aarch64-pc-windows-msvc", x64: "x86_64-pc-windows-msvc" },
  };
  return triples[platform][arch] ?? null;
}

function verifyPlatformSignature(path: string, platform: NativePlatform): Promise<boolean> {
  const command =
    platform === "darwin"
      ? "/usr/bin/codesign"
      : join(
          process.env.SystemRoot ?? "C:\\Windows",
          "System32",
          "WindowsPowerShell",
          "v1.0",
          "powershell.exe",
        );
  const args =
    platform === "darwin"
      ? ["--verify", "--strict", path]
      : [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "$signature = Get-AuthenticodeSignature -LiteralPath $env:BIGBUD_NATIVE_BINARY; " +
            "if ($signature.Status -ne 'Valid' -or $null -eq $signature.SignerCertificate) { exit 1 }",
        ];
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      stdio: "ignore",
      ...(platform === "win32" ? { env: { ...process.env, BIGBUD_NATIVE_BINARY: path } } : {}),
    });
    let settled = false;
    const finish = (verified: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      resolve(verified);
    };
    const timeout = setTimeout(() => {
      child.kill();
      finish(false);
    }, 5_000);
    child.once("error", () => finish(false));
    child.once("exit", (code, signal) => finish(code === 0 && signal === null));
  });
}

/** Verifies staged bytes directly, or verifies the platform signature after signing rewrites them. */
export async function verifyPackagedMaintenanceBinary(
  binaryPath: string,
  platform: NodeJS.Platform = process.platform,
  verifySignature: (
    path: string,
    platform: NativePlatform,
  ) => boolean | Promise<boolean> = verifyPlatformSignature,
  arch: string = process.arch,
): Promise<boolean> {
  try {
    const manifestPath = join(dirname(binaryPath), "artifact-manifest.json");
    const [manifestText, bytes] = await Promise.all([
      readFile(manifestPath, "utf8"),
      readFile(binaryPath),
    ]);
    const manifest = JSON.parse(manifestText) as {
      readonly schemaVersion?: unknown;
      readonly binary?: unknown;
      readonly targetTriple?: unknown;
      readonly sizeBytes?: unknown;
      readonly sha256?: unknown;
    };
    if (
      manifest.schemaVersion !== 1 ||
      manifest.binary !== basename(binaryPath) ||
      manifest.targetTriple !== expectedTargetTriple(platform as NativePlatform, arch) ||
      !Number.isSafeInteger(manifest.sizeBytes) ||
      (manifest.sizeBytes as number) <= 0 ||
      typeof manifest.sha256 !== "string" ||
      !/^[0-9a-f]{64}$/.test(manifest.sha256)
    ) {
      return false;
    }
    const digest = createHash("sha256").update(bytes).digest("hex");
    if (manifest.sizeBytes === bytes.length && manifest.sha256 === digest) return true;
    if (platform !== "darwin" && platform !== "win32") return false;
    return await verifySignature(binaryPath, platform);
  } catch {
    return false;
  }
}

/**
 * Resolves only bigbud's staged desktop sidecar or the repository's Cargo debug
 * output. It does not consult PATH, cwd, environment-provided paths, or projects.
 */
export function resolveMaintenanceBinary(name: MaintenanceBinaryName): Promise<string | null> {
  return resolveBinary(name, false);
}

// Only the desktop layer admits this resolver after checking server mode and inherited IPC.
export function resolveDesktopMaintenanceBinary(
  name: MaintenanceBinaryName,
): Promise<string | null> {
  return resolveBinary(name, true);
}

async function resolveBinary(
  name: MaintenanceBinaryName,
  desktopOwner: boolean,
): Promise<string | null> {
  const platform = process.platform;
  const fileName = binaryFileName(name, platform);
  const moduleDirectory = dirname(fileURLToPath(import.meta.url));
  const serverDir = serverDirectory(import.meta.url);
  if (process.env.BIGBUD_DESKTOP_PACKAGED === "1") {
    const packagedPath = packagedBinaryPath(serverDir, name, platform);
    if (
      (await isExecutableFile(packagedPath, platform)) &&
      (await verifyPackagedMaintenanceBinary(packagedPath, platform as NativePlatform))
    ) {
      return packagedPath;
    }
    return null;
  }

  if (basename(moduleDirectory) === "dist") {
    // Desktop development and standalone npm both launch dist/bin.mjs.
    if (
      !distributionWorkerAllowed(
        name,
        desktopOwner,
        process.env.BIGBUD_DESKTOP_PACKAGED,
        process.connected === true && typeof process.send === "function",
      )
    )
      return null;
    const distributionPath = standaloneBinaryPath(serverDir, name, platform);
    if (
      (await isExecutableFile(distributionPath, platform)) &&
      (await verifyPackagedMaintenanceBinary(distributionPath, platform as NativePlatform))
    ) {
      return distributionPath;
    }
    return null;
  }

  const developmentPath = resolve(serverDir, "../..", "target", "debug", fileName);
  return (await isExecutableFile(developmentPath, platform)) ? developmentPath : null;
}
