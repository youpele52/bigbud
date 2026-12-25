import { it } from "@effect/vitest";
import { Effect, FileSystem, Path } from "effect";
import { expect } from "vitest";

import { TextGeneration } from "../Services/TextGeneration.ts";
import { CODEX_TOOL_FREE_ARGS } from "./CodexTextGeneration.runner.ts";
import {
  CodexTextGenerationTestLayer,
  DEFAULT_TEST_MODEL_SELECTION,
  withFakeCodexEnv,
} from "./CodexTextGeneration.test.helpers.ts";

/** Runs `generate` against the fake CLI and returns the arguments it received. */
function captureCodexArgs<A, E, R>(output: unknown, generate: Effect.Effect<A, E, R>) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "bigbud-codex-args-" });
    const recordArgsPath = path.join(dir, "args.txt");
    yield* withFakeCodexEnv({ output: JSON.stringify(output), recordArgsPath }, generate);
    const recorded = yield* fs.readFileString(recordArgsPath);
    return recorded.split("\n").slice(0, -1);
  });
}

function expectToolFree(args: ReadonlyArray<string>) {
  const start = args.indexOf(CODEX_TOOL_FREE_ARGS[0]);
  expect(start).toBeGreaterThan(-1);
  expect(args.slice(start, start + CODEX_TOOL_FREE_ARGS.length)).toEqual([...CODEX_TOOL_FREE_ARGS]);
  expect(args).toEqual(expect.arrayContaining(["exec", "--ephemeral", "-s", "read-only"]));
}

it.layer(CodexTextGenerationTestLayer)("Codex tool-free voice operations", (it) => {
  it.effect("runs spoken summaries without tools, MCP servers or user config", () =>
    Effect.gen(function* () {
      const textGeneration = yield* TextGeneration;
      const args = yield* captureCodexArgs(
        { summary: " Done. " },
        Effect.gen(function* () {
          const generated = yield* textGeneration.generateSpokenSummary!({
            cwd: process.cwd(),
            text: "Reply text",
            modelSelection: DEFAULT_TEST_MODEL_SELECTION,
          });
          expect(generated).toEqual({ summary: "Done." });
        }),
      );
      expectToolFree(args);
    }),
  );

  it.effect("runs dictation cleanup without tools, MCP servers or user config", () =>
    Effect.gen(function* () {
      const textGeneration = yield* TextGeneration;
      const args = yield* captureCodexArgs(
        { dropIds: [1] },
        Effect.gen(function* () {
          const generated = yield* textGeneration.generateDictationCleanup!({
            cwd: process.cwd(),
            text: "go go",
            candidates: [{ id: 1, start: 0, end: 3 }],
            modelSelection: DEFAULT_TEST_MODEL_SELECTION,
          });
          expect(generated).toEqual({ dropIds: [1] });
        }),
      );
      expectToolFree(args);
    }),
  );

  it.effect("keeps the normal read-only run for other text generation", () =>
    Effect.gen(function* () {
      const textGeneration = yield* TextGeneration;
      const args = yield* captureCodexArgs(
        { title: "Fix reconnects" },
        textGeneration.generateThreadTitle({
          cwd: process.cwd(),
          message: "Fix reconnects",
          modelSelection: DEFAULT_TEST_MODEL_SELECTION,
        }),
      );
      expect(args).toEqual(expect.arrayContaining(["exec", "--ephemeral", "-s", "read-only"]));
      for (const flag of ["--ignore-user-config", "--disable", 'web_search="disabled"']) {
        expect(args).not.toContain(flag);
      }
    }),
  );
});
