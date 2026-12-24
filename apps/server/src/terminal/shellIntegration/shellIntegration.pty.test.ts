import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { spawn, type IPty } from "node-pty";
import { afterEach, describe, expect, it } from "vitest";
import { decodeCutTerminalValue } from "../activity/terminalWorkSignalReader.ts";
import { installShellIntegration, shellIntegrationEnv } from "./shellIntegration.ts";

/** Interactive shells driven through the production integration files in disposable homes. */
const SHELLS = {
  zsh: ["/bin/zsh"].find(existsSync),
  bash: "/bin/bash",
  fish: findFish(),
} as const;

function findFish(): string | undefined {
  return ["/opt/homebrew/bin/fish", "/usr/local/bin/fish", "/usr/bin/fish"].find(existsSync);
}

const AUTOSUGGESTIONS = [
  "/opt/homebrew/share/zsh-autosuggestions/zsh-autosuggestions.zsh",
  "/usr/share/zsh-autosuggestions/zsh-autosuggestions.zsh",
  "/usr/share/zsh/plugins/zsh-autosuggestions/zsh-autosuggestions.zsh",
].find(existsSync);

interface Mark {
  readonly kind: string;
  readonly params: ReadonlyMap<string, string>;
  readonly bytes: number;
}

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function startShell(shell: keyof typeof SHELLS, rc = "") {
  const binary = SHELLS[shell];
  if (!binary) throw new Error(`${shell} missing`);
  const home = await mkdtemp(path.join(tmpdir(), "bigbud-si-pty-"));
  const files = await installShellIntegration(path.join(home, "integration"));
  await writeFile(path.join(home, shell === "zsh" ? ".zshrc" : ".bashrc"), `${rc}\n`);
  const base = { HOME: home, PATH: "/usr/bin:/bin", TERM: "xterm-256color", LANG: "en_US.UTF-8" };
  // Production merges the additions into the pane's environment the same way.
  const env = { ...base, ...shellIntegrationEnv(files, base, false) };
  const args = shell === "bash" ? ["--rcfile", path.join(home, ".bashrc"), "-i"] : ["-i"];
  const pty: IPty = spawn(binary, args, { cwd: home, env, cols: 200, rows: 30 });
  let output = "";
  pty.onData((data) => {
    output += data;
  });
  cleanups.push(async () => {
    pty.kill();
    await rm(home, { recursive: true, force: true });
  });
  const marks = () =>
    // eslint-disable-next-line no-control-regex
    [...output.matchAll(/\u001b\]133;([^\u0007]*)\u0007/g)].map(([, body = ""]): Mark => {
      const [kind = "", ...rest] = body.split(";");
      const params = new Map(
        rest.map((param) => [
          param.slice(0, param.indexOf("=")),
          param.slice(param.indexOf("=") + 1),
        ]),
      );
      return { kind, params, bytes: body.length };
    });
  const waitFor = async (count: (all: Mark[]) => boolean) => {
    for (let i = 0; i < 200; i++) {
      if (count(marks())) return marks();
      await delay(25);
    }
    throw new Error(`timed out; markers: ${JSON.stringify(marks().map((m) => m.kind))}`);
  };
  const run = async (line: string) => {
    const before = marks().filter((mark) => mark.kind === "A").length;
    // macOS ptys hold about 1 KiB of pending input, so long lines are typed in chunks.
    for (let at = 0; at < line.length; at += 128) {
      pty.write(line.slice(at, at + 128));
      await delay(10);
    }
    pty.write("\r");
    return waitFor((all) => all.filter((mark) => mark.kind === "A").length > before);
  };
  return { home, marks, waitFor, run };
}

const tagged = (marks: Mark[], kind: string) =>
  marks.filter((mark) => mark.kind === kind && mark.params.get("bb") === "1");

describe.each((["zsh", "bash"] as const).filter((shell) => SHELLS[shell]))(
  "%s tagged markers",
  (shell) => {
    it("marks the first prompt before any command and reports the first command once", async () => {
      const session = await startShell(shell);
      const first = await session.waitFor((all) => tagged(all, "A").length === 1);
      expect(first.map((mark) => mark.kind)).toEqual(["A"]);
      expect(tagged(first, "A")[0]?.params.get("native")).toBe("none");
      expect(decodeURIComponent(tagged(first, "A")[0]?.params.get("cwd_url") ?? "")).toContain(
        "bigbud-si-pty-",
      );
      expect(tagged(first, "A")[0]?.params.get("cwd_full")).toBe("1");
      const after = await session.run("echo one");
      expect(after.map((mark) => mark.kind)).toEqual(["A", "C", "D", "A"]);
      expect(after.filter((mark) => mark.kind === "C")).toHaveLength(1);
    });

    it("sends the full command uncut and keeps notifications' 240-byte text", async () => {
      const session = await startShell(shell);
      await session.waitFor((all) => tagged(all, "A").length === 1);
      const marks = await session.run("echo   two  spaces");
      const started = tagged(marks, "C")[0];
      const key = shell === "bash" ? "history_url" : "cmdline_url";
      expect(decodeURIComponent(started?.params.get(key) ?? "")).toBe("echo   two  spaces");
      expect(started?.params.get(shell === "bash" ? "history_full" : "cmdline_full")).toBe("1");
    });

    it("drops the full flag for a long non-ASCII command but stays under the reader's limit", async () => {
      const session = await startShell(shell);
      await session.waitFor((all) => tagged(all, "A").length === 1);
      const line = `echo ${"é".repeat(700)}`;
      const marks = await session.run(line);
      const started = tagged(marks, "C")[0];
      expect(started).toBeDefined();
      expect(started?.bytes).toBeLessThan(4096);
      expect(started?.params.get("cmdline_full")).toBeUndefined();
      expect(started?.params.get("history_full")).toBeUndefined();
      // Valid UTF-8 percent-encoding (bash 3.2 used to sign-extend bytes over 0x7f).
      expect(decodeCutTerminalValue(started?.params.get("cmdline_url") ?? "")).toMatch(/^echo é+$/);
      expect(marks.at(-2)?.kind).toBe("D");
    });
  },
);

describe("bash history rules", () => {
  it("sends no history line for commands the user's history rules drop", async () => {
    const session = await startShell("bash", "HISTCONTROL=ignoreboth");
    await session.waitFor((all) => tagged(all, "A").length === 1);
    await session.run("echo same");
    await session.run("echo same");
    const marks = await session.run(" echo hidden");
    const started = tagged(marks, "C");
    expect(started.map((mark) => mark.params.has("history_url"))).toEqual([true, false, false]);
    // Notifications still get the first simple command.
    expect(decodeURIComponent(started[2]?.params.get("cmdline_url") ?? "")).toBe("echo hidden");
  });

  it("reads the entry number after other PROMPT_COMMAND parts move it", async () => {
    // Appended, as users do: bigbud's own loader runs from PROMPT_COMMAND too.
    const rc = `HISTCONTROL=ignoreboth; PROMPT_COMMAND+=$'\\nhistory -s "from elsewhere"'`;
    const session = await startShell("bash", rc);
    await session.waitFor((all) => tagged(all, "A").length === 1);
    await session.run("echo kept");
    const started = tagged(await session.run(" echo hidden"), "C");
    expect(started.at(-1)?.params.has("history_url")).toBe(false);
  });
});

describe.runIf(SHELLS.zsh && AUTOSUGGESTIONS)("zsh with zsh-autosuggestions", () => {
  it("reports the plugin, and none after it is disabled", async () => {
    const session = await startShell("zsh", `source ${AUTOSUGGESTIONS}`);
    const first = await session.waitFor((all) => tagged(all, "A").length === 1);
    expect(tagged(first, "A")[0]?.params.get("native")).toBe("zsh-autosuggestions");
    const marks = await session.run("_zsh_autosuggest_disable");
    expect(tagged(marks, "A").at(-1)?.params.get("native")).toBe("none");
  });
});

describe.runIf(SHELLS.fish)("fish tagged markers", () => {
  it("marks prompts with the fish report and sends full commands", async () => {
    const session = await startShell("fish");
    await session.waitFor((all) => tagged(all, "A").length === 1);
    const marks = await session.run("echo one");
    expect(tagged(marks, "A")[0]?.params.get("native")).toBe("fish");
    expect(decodeURIComponent(tagged(marks, "C")[0]?.params.get("cmdline_url") ?? "")).toBe(
      "echo one",
    );
  });
});

if (!SHELLS.zsh) console.info("shellIntegration.pty: zsh not installed; skipped");
if (!AUTOSUGGESTIONS)
  console.info("shellIntegration.pty: zsh-autosuggestions not installed; skipped");
if (!SHELLS.fish) console.info("shellIntegration.pty: fish not installed; skipped");
