import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import type { Provider } from "./qualification.fixtures.ts";

const terminalStyle = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

export function validateCaskDryRun(
  mode: "upgrade" | "staged",
  output: string,
  provider: Pick<Provider, "token">,
  from?: string,
  to?: string,
) {
  const evidence = output.trim();
  const lines = evidence
    .replaceAll(terminalStyle, "")
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/^==>\s*/, ""))
    .filter(Boolean);
  const [header, change] = lines;
  const valid =
    mode === "staged"
      ? lines.length === 2 && header === "Would install 1 cask:" && change === provider.token
      : lines.length === 2 &&
        /^Would upgrade 1 (?:requested )?outdated package:$/.test(header ?? "") &&
        !!from &&
        !!to &&
        change === `${provider.token} ${from} -> ${to}`;
  if (!valid) throw new Error(`Homebrew ${mode} dry-run did not identify the selected cask action`);
  return {
    command: mode === "upgrade" ? "brew upgrade --dry-run --cask" : "brew install --dry-run --cask",
    outputDigest: createHash("sha256").update(evidence).digest("hex"),
    selectedToken: provider.token,
  };
}

export async function verifyLauncherHealth(
  provider: Provider,
  launcherPath: string,
  version: string,
  execute: (
    path: string,
    args: string[],
    options: { cwd: string; env: NodeJS.ProcessEnv; timeout: number; maxBuffer: number },
  ) => Promise<{ stdout: string | Buffer; stderr: string | Buffer }> = (path, args, options) =>
    promisify(execFile)(path, args, options),
) {
  if (basename(launcherPath) !== provider.bin)
    throw new Error("Launcher path does not match the selected provider");
  const base = process.env.CLAUDE_JOB_DIR ? join(process.env.CLAUDE_JOB_DIR, "tmp") : tmpdir();
  const root = await mkdtemp(join(base, "bigbud-qualification-health-"));
  const home = join(root, "home");
  const temporary = join(root, "tmp");
  try {
    await mkdir(home, { mode: 0o700 });
    await mkdir(temporary, { mode: 0o700 });
    const result = await execute(launcherPath, ["--version"], {
      cwd: root,
      env: {
        HOME: home,
        TMPDIR: temporary,
        PATH: `${dirname(launcherPath)}:${dirname(process.execPath)}:/usr/bin:/bin`,
        LC_ALL: "C",
      },
      timeout: 15000,
      maxBuffer: 32768,
    }).catch(() => {
      throw new Error("Provider version probe failed");
    });
    const output = `${result.stdout}\n${result.stderr}`;
    const first = result.stdout.toString().trim().split(/\r?\n/)[0] ?? "";
    const actual =
      provider.bin === "codex"
        ? /^codex-cli (\d+\.\d+\.\d+)$/.exec(first)?.[1]
        : /^(\d+\.\d+\.\d+) \(Claude Code\)$/.exec(first)?.[1];
    if (actual !== version)
      throw new Error("Installed launcher --version output did not match the selected release");
    return {
      command: "--version",
      version,
      outputDigest: createHash("sha256").update(output).digest("hex"),
      credentialEnvironment: "empty",
      modelCalls: false,
    };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
