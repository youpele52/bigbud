import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { Effect, Fiber, Layer } from "effect";
import { afterEach, beforeEach, expect } from "vitest";

import { ServerConfig } from "../../startup/config.ts";
import { ServerSettingsService } from "../../ws/serverSettings.ts";
import { TextGeneration } from "../Services/TextGeneration.ts";
import { ClaudeTextGenerationLive } from "./ClaudeTextGeneration.ts";

const TestLayer = ClaudeTextGenerationLive.pipe(
  Layer.provideMerge(ServerSettingsService.layerTest()),
  Layer.provideMerge(
    ServerConfig.layerTest(process.cwd(), { prefix: "bigbud-claude-terminal-test-" }),
  ),
  Layer.provideMerge(NodeServices.layer),
);

let dir = "";
let previousPath: string | undefined;
// Real time: the layer's test clock does not move on its own.
const realDelay = Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 10)));
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "bigbud-fake-claude-"));
  // One argument per line, so an empty `--tools ""` value stays visible.
  writeFileSync(
    path.join(dir, "claude"),
    [
      "#!/bin/sh",
      // Hang mode stands in for a slow model: the PID is the process the runner must end.
      `if [ -n "$BIGBUD_FAKE_CLAUDE_HANG" ]; then echo $$ > "${dir}/pid"; exec sleep 30; fi`,
      `for arg in "$@"; do printf '%s\\n' "$arg"; done > "${dir}/args"`,
      `pwd > "${dir}/cwd"`,
      "cat >/dev/null",
      `printf '%s' '{"structured_output":{"command":"git checkout main"}}'`,
    ].join("\n"),
    { mode: 0o755 },
  );
  previousPath = process.env.PATH;
  process.env.PATH = `${dir}:${previousPath ?? ""}`;
});
afterEach(() => {
  delete process.env.BIGBUD_FAKE_CLAUDE_HANG;
  process.env.PATH = previousPath;
  rmSync(dir, { recursive: true, force: true });
});

it.layer(TestLayer)("Claude terminal command suggestions", (it) => {
  it.effect("run tool-free, without permission bypass, in the folder they are given", () =>
    Effect.gen(function* () {
      const generation = yield* TextGeneration;
      const cwd = mkdtempSync(path.join(tmpdir(), "bigbud-empty-"));
      const result = yield* generation.generateTerminalCommandSuggestion!({
        cwd,
        context: { line: "git chec", recentCommands: [], shell: "zsh", os: "macos" },
        modelSelection: { provider: "claudeAgent", model: "claude-haiku-4-5" },
      });
      expect(result).toEqual({ command: "git checkout main" });
      const args = readFileSync(path.join(dir, "args"), "utf8").split("\n");
      const after = (flag: string) => args[args.indexOf(flag) + 1];
      expect(after("--tools")).toBe("");
      expect(after("--setting-sources")).toBe("");
      for (const flag of ["--strict-mcp-config", "--no-session-persistence"])
        expect(args).toContain(flag);
      expect(args).toContain("--disable-slash-commands");
      expect(args).not.toContain("--dangerously-skip-permissions");
      expect(readFileSync(path.join(dir, "cwd"), "utf8").trim()).toContain(path.basename(cwd));
      rmSync(cwd, { recursive: true, force: true });
    }),
  );

  it.effect("leave the other operations' arguments unchanged", () =>
    Effect.gen(function* () {
      const generation = yield* TextGeneration;
      yield* generation
        .generatePromptSuggestion({
          cwd: dir,
          transcript: "user: hi",
          modelSelection: { provider: "claudeAgent", model: "claude-haiku-4-5" },
        })
        .pipe(Effect.ignore);
      const args = readFileSync(path.join(dir, "args"), "utf8").split("\n");
      expect(args).toContain("--dangerously-skip-permissions");
      expect(args).not.toContain("--strict-mcp-config");
    }),
  );

  it.effect("end the provider process when the request is interrupted", () =>
    Effect.gen(function* () {
      const generation = yield* TextGeneration;
      process.env.BIGBUD_FAKE_CLAUDE_HANG = "1";
      const fiber = yield* generation.generateTerminalCommandSuggestion!({
        cwd: dir,
        context: { line: "git chec", recentCommands: [], shell: "zsh", os: "macos" },
        modelSelection: { provider: "claudeAgent", model: "claude-haiku-4-5" },
      }).pipe(Effect.forkChild);
      const pidFile = path.join(dir, "pid");
      for (let i = 0; i < 200 && !existsSync(pidFile); i++) yield* realDelay;
      const pid = Number(readFileSync(pidFile, "utf8").trim());
      const alive = () => {
        try {
          process.kill(pid, 0);
          return true;
        } catch {
          return false;
        }
      };
      expect(alive()).toBe(true);
      yield* Fiber.interrupt(fiber);
      for (let i = 0; i < 200 && alive(); i++) yield* realDelay;
      expect(alive()).toBe(false);
    }),
  );
});
