import { constants, openSync, closeSync } from "node:fs";
import { chmod, copyFile, lstat, mkdir, readdir, realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import { readElf } from "../../../workspace-access/WorkspaceNativeSandbox.linux.elf.ts";
import type { LinuxPrepareContext } from "../../../workspace-access/WorkspaceNativeSandbox.launch.ts";

/**
 * The only Copilot CLI version allowed for private use (the SDK 2.0.16 pairing), checked again
 * over its protocol. Both checks are exact, so any other version or protocol fails closed. The
 * cross-workspace qualification must be rerun for this version on every platform it covers.
 */
export const isolatedCopilotVersion = "1.0.129";
export const isolatedCopilotProtocolVersion = 4;

/**
 * The last CLI version that passed the cross-workspace qualification. The private route stays
 * closed until it equals `isolatedCopilotVersion`. After step 12 of
 * docs/plans/2026-12-23-copilot-download-only-sdk-v2-plan.md passes on every covered platform,
 * set it to `isolatedCopilotVersion` and record the evidence in that plan.
 */
export const isolatedCopilotQualifiedVersion: string = "1.0.69";

export const isolatedCopilotQualified = () =>
  isolatedCopilotQualifiedVersion === isolatedCopilotVersion;

/**
 * The native Linux Copilot CLI unpacks its bundled package (JavaScript and native
 * addons) into a cache before it runs, and the sandbox's `/state` is `noexec`, so
 * addons there cannot load. The package is unpacked once ahead of time into the
 * read-only payload instead, and the CLI is pointed at it with auto-update off.
 */
const CACHE = "copilot-cache";
export const copilotLinuxEnv = {
  COPILOT_CACHE_HOME: `/payload/${CACHE}`,
  COPILOT_AUTO_UPDATE: "false",
  // The SDK sets this in the environment, which the Linux launcher does not forward.
  COPILOT_DISABLE_KEYTAR: "1",
  // Its native HTTP client refuses to start without trust roots, even for loopback HTTP.
  SSL_CERT_FILE: "/payload/copilot-ca.pem",
} as const;

/** Where distributions keep the public CA bundle; the first trusted one is copied. */
const CA_BUNDLES = [
  "/etc/ssl/certs/ca-certificates.crt",
  "/etc/pki/tls/certs/ca-bundle.crt",
  "/etc/ssl/ca-bundle.pem",
  "/etc/ssl/cert.pem",
];
const MAX_CA_BYTES = 8 * 1024 * 1024;

const MAX_FILES = 20_000;
const MAX_BYTES = 1536 * 1024 * 1024;
const NAME = /^[\w@.+-]{1,255}$/u;

function refused(): never {
  throw new Error("Unqualified private Copilot package.");
}

async function only(dir: string, filter: (name: string) => boolean) {
  const names = (await readdir(dir)).filter(filter);
  if (names.length !== 1) refused();
  return names[0]!;
}

/** Copies the unpacked tree: folders and regular files only, bounded, never a link. */
async function copyTree(from: string, to: string, budget: { files: number; bytes: number }) {
  await mkdir(to, { mode: 0o700 });
  for (const name of await readdir(from)) {
    if (!NAME.test(name) || name === "." || name === "..") refused();
    const source = join(from, name);
    const target = join(to, name);
    const entry = await lstat(source);
    if (entry.isDirectory()) {
      await copyTree(source, target, budget);
      continue;
    }
    budget.files -= 1;
    budget.bytes -= entry.size;
    if (!entry.isFile() || budget.files < 0 || budget.bytes < 0) refused();
    await copyFile(source, target, constants.COPYFILE_EXCL);
    await chmod(target, entry.mode & 0o100 ? 0o500 : 0o400);
  }
}

/** Public trust roots only: a root-owned, read-only system file copied into the payload. */
async function stageCaBundle(dir: string) {
  for (const candidate of CA_BUNDLES) {
    const file = await realpath(candidate).catch(() => undefined);
    const entry = file && (await stat(file));
    if (!entry || !entry.isFile() || entry.uid !== 0 || entry.mode & 0o022) continue;
    if (entry.size > MAX_CA_BYTES) continue;
    const target = join(dir, "copilot-ca.pem");
    await copyFile(file, target, constants.COPYFILE_EXCL);
    await chmod(target, 0o400);
    return;
  }
  refused();
}

/** Native addons the CLI loads, so their libraries are bound too. */
async function addons(root: string) {
  const found: string[] = [];
  const prebuilds = join(root, "prebuilds");
  for (const platform of await readdir(prebuilds).catch(() => [])) {
    for (const name of await readdir(join(prebuilds, platform))) {
      if (!name.endsWith(".node")) continue;
      const path = join(prebuilds, platform, name);
      const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        // Another architecture's addon is never loaded here.
        if (readElf(fd)) found.push(path);
      } finally {
        closeSync(fd);
      }
    }
  }
  return found;
}

/**
 * Lets the staged CLI unpack its own bundled package once, offline, into a fresh
 * `/state`, then copies the completed package into the payload. Returns the native
 * addons it will load.
 */
export async function prepareCopilotPayload(context: LinuxPrepareContext) {
  await stageCaBundle(context.dir);
  const run = await context.run(["--version"], {
    COPILOT_CACHE_HOME: "/state/cache",
    COPILOT_AUTO_UPDATE: "false",
    LANG: "en_US.UTF-8",
  });
  try {
    const pkg = join(run.data, "cache", "pkg");
    const platform = await only(pkg, (name) => !name.startsWith("."));
    const unpacked = join(pkg, platform, isolatedCopilotVersion);
    const complete = await lstat(join(unpacked, ".extraction-complete")).catch(() => undefined);
    if (!complete?.isFile() || !/^[a-z]+-(?:x64|arm64)$/u.test(platform)) refused();
    const target = join(context.dir, CACHE, "pkg", platform);
    await mkdir(target, { recursive: true, mode: 0o700 });
    const installed = join(target, isolatedCopilotVersion);
    await copyTree(unpacked, installed, { files: MAX_FILES, bytes: MAX_BYTES });
    return addons(installed);
  } finally {
    await run.dispose();
  }
}
