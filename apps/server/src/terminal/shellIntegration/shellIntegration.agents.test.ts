import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { posixAgentWrappers } from "./shellIntegration.agents.ts";

const dirs: string[] = [];
async function executable(directory: string, name: string, content: string): Promise<string> {
  const filename = path.join(directory, name);
  await writeFile(filename, content, { mode: 0o755 });
  return filename;
}

afterEach(async () => {
  await Promise.all(
    dirs.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("native Claude shell wrapper", () => {
  it("passes absolute provider path and argv through the native launcher to the child", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "bigbud-wrapper-"));
    dirs.push(directory);
    const resultFile = path.join(directory, "child-argv");
    const provider = await executable(
      directory,
      "claude",
      '#!/bin/sh\nif [ "$1" = "--help" ]; then echo --settings; exit 0; fi\nprintf "%s\\n" "$@" >> "$CHILD_ARGS"\n',
    );
    expect(path.isAbsolute(provider)).toBe(true);
    const nativeLauncher = await executable(
      directory,
      "native launcher",
      '#!/bin/sh\n[ "$1" = "--terminal-launch-claude" ] || exit 91\necho native >> "$NATIVE_CALLS"\nshift\nexec "$@"\n',
    );
    const nativeCalls = path.join(directory, "native-calls");
    const hookSettings = path.join(directory, "claude-hooks.json");
    await writeFile(hookSettings, '{"hooks":{}}\n');
    const script = `${posixAgentWrappers(() => "false")}\nclaude 'argument with spaces' --resume\nclaude --settings user.json plain\n`;
    const child = spawn("/bin/bash", ["-c", script], {
      env: {
        ...process.env,
        PATH: `${directory}:/usr/bin:/bin`,
        CHILD_ARGS: resultFile,
        NATIVE_CALLS: nativeCalls,
        BIGBUD_TERMINAL_AGENT_HOOKS: "1",
        BIGBUD_CLAUDE_HOOKS: hookSettings,
        BIGBUD_TERMINAL_LAUNCH_SOCKET: "/private/launch.sock",
        BIGBUD_TERMINAL_LAUNCH_TOKEN: "registration-token",
        BIGBUD_TERMINAL_LAUNCHER_BINARY: nativeLauncher,
      },
      stdio: "ignore",
    });
    const exitCode = await new Promise<number>((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", (code) => resolve(code ?? -1));
    });
    expect(exitCode).toBe(0);
    expect(await readFile(resultFile, "utf8")).toBe(
      "argument with spaces\n--resume\n--settings\nuser.json\nplain\n",
    );
    expect(await readFile(nativeCalls, "utf8")).toBe("native\n");
  });
});

describe("native Codex shell wrapper", () => {
  const runCodex = async (structured: boolean) => {
    const directory = await mkdtemp(path.join(tmpdir(), "bigbud-codex-wrapper-"));
    dirs.push(directory);
    const resultFile = path.join(directory, "child-argv");
    await executable(
      directory,
      "codex",
      '#!/bin/sh\nif [ "$1" = "--help" ]; then echo --config; exit 0; fi\nprintf "%s\\n" "$@" >> "$CHILD_ARGS"\n',
    );
    const nativeLauncher = await executable(
      directory,
      "native launcher",
      '#!/bin/sh\n[ "$1" = "--terminal-launch-codex" ] || exit 91\nshift\necho native >> "$CHILD_ARGS"\nexec "$@"\n',
    );
    const script = `${posixAgentWrappers(() => "false")}\ncodex --model x 'two words'\n`;
    const child = spawn("/bin/bash", ["-c", script], {
      env: {
        ...process.env,
        HOME: directory,
        PATH: `${directory}:/usr/bin:/bin`,
        CHILD_ARGS: resultFile,
        BIGBUD_TERMINAL_AGENT_HOOKS: "1",
        BIGBUD_CODEX_NOTIFY: '["/legacy/notify"]',
        ...(structured
          ? {
              BIGBUD_TERMINAL_LAUNCH_SOCKET: "/private/launch.sock",
              BIGBUD_TERMINAL_LAUNCH_TOKEN: "registration-token",
              BIGBUD_TERMINAL_LAUNCHER_BINARY: nativeLauncher,
            }
          : {}),
      },
      stdio: "ignore",
    });
    expect(
      await new Promise<number>((resolve, reject) => {
        child.once("error", reject);
        child.once("exit", (code) => resolve(code ?? -1));
      }),
    ).toBe(0);
    return readFile(resultFile, "utf8");
  };

  it("uses the native launcher instead of the legacy notify when registered", async () => {
    expect(await runCodex(true)).toBe("native\n--model\nx\ntwo words\n");
  });

  it("keeps the legacy notify path without a launch registration", async () => {
    expect(await runCodex(false)).toBe('-c\nnotify=["/legacy/notify"]\n--model\nx\ntwo words\n');
  });
});

// The wrapper resolves the provider with `type -P` under bash and `whence -p` under zsh. bash is
// always present; zsh is not installed on every CI runner, so it runs wherever it exists.
const posixShells: ReadonlyArray<readonly [shell: string, flags: ReadonlyArray<string>]> = [
  ["/bin/bash", ["-c"]],
  ...(existsSync("/bin/zsh") ? [["/bin/zsh", ["-fc"]] as const] : []),
];

describe.each(["copilot", "omp", "pi", "opencode"])("native %s shell wrapper", (name) => {
  it.each(posixShells)(
    "launches interactive sessions natively and leaves prompt mode alone under %s",
    async (shell, flags) => {
      const directory = await mkdtemp(path.join(tmpdir(), "bigbud-copilot-wrapper-"));
      dirs.push(directory);
      const resultFile = path.join(directory, "child-argv");
      await executable(directory, name, '#!/bin/sh\nprintf "%s\\n" "$@" >> "$CHILD_ARGS"\n');
      const nativeLauncher = await executable(
        directory,
        "native launcher",
        '#!/bin/sh\n[ "$1" = "--terminal-launch-' +
          name +
          '" ] || exit 91\nshift\necho native >> "$CHILD_ARGS"\nexec "$@"\n',
      );
      const calls =
        name === "opencode"
          ? [
              "run --standalone --session ses_1 'two words' serve",
              "run --standalone -s ses_2",
              "run --session ses_3",
              "run --standalone -s ses_4 --fork",
              "run --standalone -s bad",
            ]
          : ["--resume", "-p 'one shot'"];
      const script = [
        posixAgentWrappers(() => "false"),
        ...calls.map((args) => `${name} ${args}`),
      ].join("\n");
      const child = spawn(shell, [...flags, script], {
        env: {
          ...process.env,
          PATH: `${directory}:/usr/bin:/bin`,
          CHILD_ARGS: resultFile,
          BIGBUD_TERMINAL_AGENT_HOOKS: "1",
          BIGBUD_TERMINAL_LAUNCH_SOCKET: "/private/launch.sock",
          BIGBUD_TERMINAL_LAUNCH_TOKEN: "registration-token",
          BIGBUD_TERMINAL_LAUNCHER_BINARY: nativeLauncher,
        },
        stdio: "ignore",
      });
      expect(
        await new Promise<number>((resolve, reject) => {
          child.once("error", reject);
          child.once("exit", (code) => resolve(code ?? -1));
        }),
      ).toBe(0);
      expect(await readFile(resultFile, "utf8")).toBe(
        name === "opencode"
          ? "native\nrun\n--standalone\n--session\nses_1\ntwo words\nserve\nnative\nrun\n--standalone\n-s\nses_2\nrun\n--session\nses_3\nrun\n--standalone\n-s\nses_4\n--fork\nrun\n--standalone\n-s\nbad\n"
          : "native\n--resume\n-p\none shot\n",
      );
    },
  );
});
