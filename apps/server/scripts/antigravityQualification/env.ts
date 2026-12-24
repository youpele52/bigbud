/**
 * Private-profile layout and spawn environment (plan decision D2).
 * Never reads anything inside a profile except names, and never touches ~/.gemini.
 */
import { mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AcpClient } from "./rpc.ts";

export const ROOT = process.env.AGY_QUAL_ROOT ?? "/tmp/agy-qual";
export const APP_DATA_DIR = "antigravity-acp";

const DROPPED_PREFIXES = ["GEMINI_", "GOOGLE_", "CLOUDSDK_", "AGY_", "ANTIGRAVITY_"];
const DROPPED_KEYS = new Set(["BROWSER", "SSH_CONNECTION", "SSH_CLIENT", "SSH_TTY"]);

export interface ProfileOptions {
  readonly forceFileTokens?: boolean;
  readonly fakeSsh?: boolean;
  readonly writeAuthSettings?: boolean;
}

export function ensureDir(path: string): string {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  return path;
}

export function makeProfile(name: string, options: ProfileOptions = {}): string {
  if (!ROOT.startsWith("/tmp/")) throw new Error(`refusing non-temporary root ${ROOT}`);
  const profile = ensureDir(join(ROOT, "profiles", name));
  ensureDir(join(profile, APP_DATA_DIR));
  if (options.writeAuthSettings !== false) {
    writeFileSync(
      join(profile, APP_DATA_DIR, "settings.json"),
      `${JSON.stringify({ auth: { type: "oauth-personal" } })}\n`,
      { mode: 0o600 },
    );
  }
  return profile;
}

export function buildEnv(profile: string, options: ProfileOptions = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    const upper = key.toUpperCase();
    if (DROPPED_KEYS.has(upper) || DROPPED_PREFIXES.some((p) => upper.startsWith(p))) continue;
    env[key] = value;
  }
  env.GEMINI_HOME = profile;
  env.AGY_CLI_DISABLE_AUTO_UPDATE = "true";
  if (options.forceFileTokens) env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE = "1";
  if (options.fakeSsh) env.SSH_CONNECTION = "127.0.0.1 0 127.0.0.1 0";
  return env;
}

export function spawnAgy(
  label: string,
  profile: string,
  cwd: string,
  options: ProfileOptions & { extraArgs?: ReadonlyArray<string> } = {},
): AcpClient {
  return new AcpClient({
    label,
    command: process.env.AGY_BIN ?? "agy",
    args: [
      "acp",
      "--gemini-dir",
      profile,
      "--app-data-dir",
      APP_DATA_DIR,
      ...(options.extraArgs ?? []),
    ],
    cwd,
    env: buildEnv(profile, options),
  });
}

/** Relative names (and sizes) under a directory; never opens file contents. */
export function listNames(root: string, maxDepth = 6): string[] {
  const out: string[] = [];
  const walk = (dir: string, rel: string, depth: number) => {
    let entries: string[];
    try {
      entries = readdirSync(dir).toSorted();
    } catch {
      return;
    }
    for (const name of entries) {
      const full = join(dir, name);
      const relPath = rel ? `${rel}/${name}` : name;
      let isDir = false;
      try {
        isDir = statSync(full).isDirectory();
      } catch {
        // dangling symlink
      }
      out.push(isDir ? `${relPath}/` : relPath);
      if (isDir && depth < maxDepth) walk(full, relPath, depth + 1);
    }
  };
  walk(root, "", 0);
  return out;
}

export function duBytes(path: string): number {
  const result = Bun.spawnSync(["du", "-sk", path]);
  const kb = Number.parseInt(result.stdout.toString().split("\t")[0] ?? "0", 10);
  return Number.isFinite(kb) ? kb * 1024 : 0;
}

/** Resident memory (KB) of a process and all its descendants. */
export function treeRssKb(rootPid: number): { pids: number; rssKb: number } {
  const ps = Bun.spawnSync(["ps", "-axo", "pid=,ppid=,rss="]).stdout.toString();
  const rows = ps
    .trim()
    .split("\n")
    .map((l) => l.trim().split(/\s+/).map(Number))
    .filter((r) => r.length === 3);
  const tree = new Set([rootPid]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const [pid, ppid] of rows) {
      if (pid !== undefined && ppid !== undefined && tree.has(ppid) && !tree.has(pid)) {
        tree.add(pid);
        grew = true;
      }
    }
  }
  const rssKb = rows.filter(([pid]) => tree.has(pid!)).reduce((sum, r) => sum + (r[2] ?? 0), 0);
  return { pids: tree.size, rssKb };
}
