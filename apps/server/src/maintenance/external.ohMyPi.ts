import { execFile } from "node:child_process";
import { open, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { promisify, stripVTControlCharacters } from "node:util";
import * as Effect from "effect/Effect";
import { getOhMyPiVersion, ohMyPiEnv } from "../provider/Layers/OhMyPi/Cli.ts";
import { intervalPending } from "./policy.ts";
import { compareCodexCliVersions } from "../provider/codexCliVersion.ts";
import { resolveCommandPath } from "../utils/commandPath.ts";
import type { sourceChecks } from "./checks.ts";
import { fingerprint, type Installation } from "./inventory.ts";
import type { Owner } from "./owner.ts";

const run = promisify(execFile);
const manualReason =
  "Update this copy with its original installer. Settings can update only the stable standalone omp in ~/.local/bin selected on PATH.";

// omp resolves its write target via PATH, not process.execPath. Never follow a
// launcher, manager symlink, hard link, or another user's writable directory.
async function standalone(path: string) {
  const uid = process.getuid?.();
  if (
    uid === undefined ||
    path !== join(homedir(), ".local/bin/omp") ||
    resolveCommandPath("omp") !== path ||
    (await realpath(path)) !== path
  )
    return null;
  for (const dir of [dirname(path), dirname(dirname(path))]) {
    const info = await stat(dir);
    if (info.uid !== uid || info.mode & 0o022) return null;
  }
  const file = await open(path, "r");
  try {
    const info = await file.stat();
    if (
      !info.isFile() ||
      info.uid !== uid ||
      info.nlink !== 1 ||
      info.mode & 0o022 ||
      !(info.mode & 0o200)
    )
      return null;
    const magic = Buffer.alloc(4);
    await file.read(magic, 0, 4, 0);
    if (!["7f454c46", "cffaedfe", "cafebabe"].includes(magic.toString("hex"))) return null;
    return fingerprint("ohMyPi", path, info.dev, info.ino, info.size, info.ctimeMs);
  } finally {
    await file.close();
  }
}

// Package launchers can check the public release, but omp update may replace
// the manager's launcher. Never grant them a write, even on binary-only releases.
async function packageLauncher(path: string) {
  if (resolveCommandPath("omp") !== path) return null;
  const target = await realpath(path);
  if (!target.endsWith(join("/", "node_modules/@oh-my-pi/pi-coding-agent/src/cli.ts"))) return null;
  return fingerprint("ohMyPi", path, target, (await stat(target)).ctimeMs);
}

async function invoke(path: string, ...args: string[]) {
  const { stdout } = await run(path, args, {
    cwd: homedir(),
    env: { ...ohMyPiEnv(), NO_COLOR: "1" },
    timeout: args.length === 1 && args[0] === "update" ? 120000 : 15000,
    maxBuffer: 128 * 1024,
    windowsHide: true,
  });
  return stripVTControlCharacters(stdout).trim();
}

async function inspect(path: string) {
  const installed = await getOhMyPiVersion(path);
  if (!/^\d+\.\d+\.\d+$/.test(installed)) return null;
  const output = await invoke(path, "update", "--check");
  if (/channel:|pinned|managed by|kept up to date by/i.test(output)) return null;
  if (/^Current version: (.+)$/m.exec(output)?.[1] !== installed)
    throw new Error("Unverified version");
  const available = /^New version available: (\d+\.\d+\.\d+)$/m.exec(output)?.[1] ?? null;
  if (
    available
      ? compareCodexCliVersions(available, installed) <= 0
      : !/Already up to date$/m.test(output)
  )
    throw new Error("Unverified release");
  return { installed, available };
}

export async function checkOhMyPi(
  owner: Owner,
  row: Installation,
  manual: boolean,
  checks?: ReturnType<typeof sourceChecks>,
) {
  const p = row.program;
  const path = p.path;
  if (!path) return;
  p.canUpdate = false;
  p.canToggle = false;
  p.available = null;
  p.reason = manualReason;
  p.status = "Manual update";
  const binary = await standalone(path).catch(() => null);
  const evidence = binary ?? (await packageLauncher(path).catch(() => null));
  if (!evidence) {
    if (manual) p.installed = await getOhMyPiVersion(path).catch(() => p.installed);
    return;
  }
  row.evidence = evidence;
  p.installer = binary ? "Standalone omp" : "External package";
  p.canCheck = true;
  const state = await Effect.runPromise(owner.policy.read);
  const previous = state.items.get(p.id);
  if (!manual) {
    const pending = await checks?.pending(row);
    if (pending && pending.due > Date.now()) {
      p.nextCheck = pending.due;
      p.status = "Check postponed";
      return;
    }
    if (
      !pending &&
      previous?.evidence === evidence &&
      previous.checked &&
      !previous.offered &&
      intervalPending(previous.checked, state.policy.intervalDays)
    ) {
      p.lastChecked = previous.checked;
      p.status = "Current";
      p.reason = binary ? null : manualReason;
      return;
    }
  }
  const result = await inspect(path).catch(() => undefined);
  if (result === null) return;
  const verify = binary ? standalone : packageLauncher;
  if (!result || (await verify(path).catch(() => null)) !== evidence) {
    p.status = "Check unavailable";
    p.reason = "Could not verify the stable release. Retry or run omp update --check.";
    if (checks) p.nextCheck = await checks.postpone(row, state.policy, true);
    return;
  }
  await checks?.clear(row);
  Object.assign(p, result, {
    status: result.available ? "Update available" : "Current",
    canUpdate: !!binary && !!result.available,
    reason: binary ? null : manualReason,
    lastChecked: Date.now(),
  });
  await Effect.runPromise(
    owner.policy.checkedOffer(p.id, evidence, p.available, previous?.evidence),
  );
}

export async function upgradeOhMyPi(
  owner: Owner,
  row: Installation,
  valid: () => Promise<boolean>,
  operationId: string,
) {
  const p = row.program;
  const { path, available } = p;
  if (!path || !available || !p.canUpdate || !(await owner.reserve(operationId))) return "deferred";
  const selected = async () => {
    const settings = await Effect.runPromise(owner.serverSettings.getSettings);
    return (
      owner.external.get(p.id) === row &&
      resolveCommandPath(settings.providers.ohMyPi.binaryPath) === path &&
      (await standalone(path).catch(() => null)) === row.evidence
    );
  };
  let started = false;
  try {
    const offer = (await selected()) ? await inspect(path).catch(() => null) : null;
    if (offer?.available !== available || offer.installed !== p.installed || !(await selected())) {
      p.canUpdate = false;
      p.status = "Recheck required";
      p.reason = manualReason;
      return "rejected";
    }
    if (!(await valid())) return "deferred";
    started = true;
    p.canUpdate = false;
    p.status = "Recheck required";
    p.reason = "Check the installed version before retrying.";
    await invoke(path, "update");
    if (!(await standalone(path)) || (await getOhMyPiVersion(path)) !== available)
      return "uncertain";
    await Effect.runPromise(owner.registry.refresh("ohMyPi"));
    await Effect.runPromise(owner.policy.checkedOffer(p.id, row.evidence, null));
    Object.assign(p, {
      installed: available,
      available: null,
      status: "Current",
      reason: null,
      lastChecked: Date.now(),
    });
    return "verified";
  } catch {
    return started ? "uncertain" : "rejected";
  } finally {
    await owner.release();
  }
}
