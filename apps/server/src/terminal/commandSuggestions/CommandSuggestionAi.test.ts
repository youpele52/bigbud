import { existsSync, readdirSync } from "node:fs";

import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@bigbud/contracts/core/settings.ts";
import { TextGenerationError } from "@bigbud/contracts";
import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect, Fiber } from "effect";

import type {
  TerminalCommandSuggestionGenerationInput,
  TextGenerationShape,
} from "../../git/Services/TextGeneration.ts";
import type { TerminalCommandContext } from "../Services/Manager.ts";
import { makeCommandSuggestionAi, type CommandSuggestionAiDeps } from "./CommandSuggestionAi.ts";

const pane = { threadId: "thread-1", terminalId: "default" };
const context: TerminalCommandContext = {
  scope: "local",
  generation: "g:1",
  marked: true,
  executionTargetKind: "local",
  shellLabel: "zsh",
};
const enabled: ServerSettings = {
  ...DEFAULT_SERVER_SETTINGS,
  terminalCommandAiSuggestions: true,
  textGenerationModelSelection: { provider: "claudeAgent", model: "claude-haiku-4-5" },
};

type Generate = NonNullable<TextGenerationShape["generateTerminalCommandSuggestion"]>;

function setup(
  generate: Generate,
  overrides: Partial<Omit<CommandSuggestionAiDeps, "settings">> & {
    settings?: ServerSettings;
  } = {},
) {
  const calls: TerminalCommandSuggestionGenerationInput[] = [];
  const recent: string[] = [];
  const { settings = enabled, ...rest } = overrides;
  return makeCommandSuggestionAi({
    textGeneration: {
      generateTerminalCommandSuggestion: (input) => {
        calls.push(input);
        return generate(input);
      },
    },
    terminalManager: { commandContext: () => Effect.succeed(context) },
    history: {
      recent: (scope) => {
        recent.push(scope);
        return Effect.succeed(["npm test"]);
      },
    },
    settings: Effect.succeed(settings),
    spacingMs: 0,
    ...rest,
  }).pipe(Effect.map((ai) => ({ ai, calls, recent })));
}

const ask = (line: string, terminalId = pane.terminalId) => ({
  ...pane,
  terminalId,
  line,
  requestId: "r",
});

describe("CommandSuggestionAi", () => {
  it.effect("returns the added part, in an empty folder that is removed afterwards", () =>
    Effect.scoped(
      Effect.gen(function* () {
        let folder = "";
        const { ai, calls, recent } = yield* setup((input) =>
          Effect.sync(() => {
            folder = input.cwd;
            assert.deepEqual(readdirSync(input.cwd), []);
            return { command: `${input.context.line}kout main` };
          }),
        );
        assert.equal(yield* ai.suggest(ask("git chec")), "kout main");
        assert.isFalse(existsSync(folder));
        assert.deepEqual(calls[0]?.context.recentCommands, ["npm test"]);
        assert.deepEqual(recent, ["local"]);
        // The same context comes from the cache.
        assert.equal(yield* ai.suggest(ask("git chec")), "kout main");
        assert.equal(calls.length, 1);
      }),
    ),
  );

  it.effect("never dispatches when off, without an allowed model, or for a short line", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const generate: Generate = () => Effect.succeed({ command: "git checkout" });
        for (const settings of [
          { ...enabled, terminalCommandAiSuggestions: false },
          { ...enabled, textGenerationModelSelection: null },
          { ...enabled, textGenerationModelSelection: { provider: "cursor", model: "x" } },
          { ...enabled, textGenerationModelSelection: { provider: "opencodeV2", model: "x" } },
        ] as ServerSettings[]) {
          const { ai, calls } = yield* setup(generate, { settings });
          assert.isNull(yield* ai.suggest(ask("git chec")));
          assert.equal(calls.length, 0);
        }
        const { ai, calls } = yield* setup(generate);
        assert.isNull(yield* ai.suggest(ask("g  i")));
        assert.isNull(yield* ai.suggest(ask("API_TOKEN=abc np")));
        assert.equal(calls.length, 0);
      }),
    ),
  );

  it.effect("sends no stored command while history suggestions are off", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const settings = { ...enabled, terminalCommandHistorySuggestions: false };
        const { ai, calls, recent } = yield* setup(
          () => Effect.succeed({ command: "git checkout" }),
          { settings },
        );
        yield* ai.suggest(ask("git chec"));
        assert.deepEqual(calls[0]?.context.recentCommands, []);
        assert.deepEqual(recent, []);
      }),
    ),
  );

  it.effect("a newer request for the terminal, or the caller going away, ends the older one", () =>
    Effect.scoped(
      Effect.gen(function* () {
        let interrupted = 0;
        let started = yield* Deferred.make<void>();
        const { ai } = yield* setup((input) =>
          input.context.line === "git chec"
            ? Deferred.succeed(started, undefined).pipe(
                Effect.andThen(Effect.never),
                Effect.onInterrupt(() => Effect.sync(() => interrupted++)),
              )
            : Effect.succeed({ command: `${input.context.line} -la` }),
        );
        const first = yield* ai.suggest(ask("git chec")).pipe(Effect.forkChild);
        yield* Deferred.await(started);
        assert.equal(yield* ai.suggest(ask("ls -l")), " -la");
        assert.isNull(yield* Fiber.join(first));
        assert.equal(interrupted, 1);

        started = yield* Deferred.make<void>();
        const second = yield* ai.suggest(ask("git chec", "other")).pipe(Effect.forkChild);
        yield* Deferred.await(started);
        yield* Fiber.interrupt(second);
        assert.equal(interrupted, 2);
      }),
    ),
  );

  // Live clock: the timeout needs real time to pass.
  it.live("returns null on timeout, failure and invalid output, and spaces dispatches", () =>
    Effect.scoped(
      Effect.gen(function* () {
        let folder = "";
        const slow = yield* setup(
          (input) =>
            Effect.sync(() => {
              folder = input.cwd;
            }).pipe(Effect.andThen(Effect.never)),
          { timeoutMs: 20 },
        );
        assert.isNull(yield* slow.ai.suggest(ask("git chec")));
        // The private folder is removed after a timeout too.
        assert.isFalse(existsSync(folder));
        const failing = yield* setup(() =>
          Effect.fail(new TextGenerationError({ operation: "x", detail: "no" })),
        );
        assert.isNull(yield* failing.ai.suggest(ask("git chec")));
        const invalid = yield* setup(() => Effect.succeed({ command: "rm -rf ~" }));
        assert.isNull(yield* invalid.ai.suggest(ask("git chec")));

        let now = 0;
        const spaced = yield* setup(
          (input) => Effect.succeed({ command: `${input.context.line}x` }),
          {
            spacingMs: 1_000,
            now: () => now,
          },
        );
        assert.equal(yield* spaced.ai.suggest(ask("abc")), "x");
        assert.isNull(yield* spaced.ai.suggest(ask("abcd")));
        // A request the client sent on time may arrive a little early by the server's clock.
        now = 800;
        assert.equal(yield* spaced.ai.suggest(ask("abcd")), "x");
        assert.equal(spaced.calls.length, 2);
        assert.isNull(yield* spaced.ai.suggest(ask("abcde")));
      }),
    ),
  );

  it.live("runs at most two generations at once across terminals", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const gate = yield* Deferred.make<void>();
        let running = 0;
        let peak = 0;
        const { ai } = yield* setup((input) =>
          Effect.gen(function* () {
            running++;
            peak = Math.max(peak, running);
            yield* Deferred.await(gate);
            running--;
            return { command: `${input.context.line}!` };
          }),
        );
        const fibers = yield* Effect.forEach(["a", "b", "c"], (id) =>
          ai.suggest(ask("git chec", id)).pipe(Effect.forkChild),
        );
        // Folders are real, so wait for real time rather than a number of scheduler turns.
        yield* Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 200)));
        assert.equal(peak, 2);
        yield* Deferred.succeed(gate, undefined);
        yield* Effect.forEach(fibers, Fiber.join);
        assert.equal(peak, 2);
      }),
    ),
  );
});
