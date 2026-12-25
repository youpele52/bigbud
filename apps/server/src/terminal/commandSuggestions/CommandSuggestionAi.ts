/**
 * AI command suggestions: one model request per terminal at a time, at most two across all
 * terminals, spaced by a second per terminal, cached, and bounded by a timeout. Every failure is
 * `null`; nothing reaches the user as an error.
 */
import { recentSuccessfulModel } from "../../git/Layers/InternalTextGeneration.effective.ts";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  TERMINAL_COMMAND_AI_PROVIDERS,
  TERMINAL_COMMAND_AI_RECENT_COMMANDS,
  type TerminalCommandSuggestionAiInput,
} from "@bigbud/contracts/workspace/terminal.commandSuggestions.ts";
import type { ModelSelection } from "@bigbud/contracts/orchestration/orchestration.provider.ts";
import type { ServerSettings } from "@bigbud/contracts/core/settings.ts";
import { TextGenerationError, type ServerSettingsError } from "@bigbud/contracts";
import {
  isLongEnoughForAiSuggestion,
  isTerminalCommandHistoryEnabled,
} from "@bigbud/shared/terminalCommandHistory";
import {
  Cause,
  Context,
  Duration,
  Effect,
  Fiber,
  FiberMap,
  Option,
  type Scope,
  Semaphore,
} from "effect";

import type { TextGenerationShape } from "../../git/Services/TextGeneration.ts";
import type { CommandHistoryShape } from "../commandHistory/CommandHistory.ts";
import type { TerminalManagerShape } from "../Services/Manager.ts";
import { BoundedTtlCache } from "./CommandSuggestionAi.cache.ts";
import { buildCommandSuggestionContext } from "./CommandSuggestionAi.context.ts";
import { commandSuggestionSuffix } from "./CommandSuggestionAi.validate.ts";

export interface CommandSuggestionAiShape {
  /** The suffix to show after the typed line, or null. */
  readonly suggest: (input: TerminalCommandSuggestionAiInput) => Effect.Effect<string | null>;
}

export class CommandSuggestionAi extends Context.Service<
  CommandSuggestionAi,
  CommandSuggestionAiShape
>()("@bigbud/server/terminal/commandSuggestions/CommandSuggestionAi") {}

export interface CommandSuggestionAiDeps {
  readonly textGeneration: Pick<TextGenerationShape, "generateTerminalCommandSuggestion">;
  readonly terminalManager: Pick<TerminalManagerShape, "commandContext">;
  readonly history?: Pick<CommandHistoryShape, "recent"> | undefined;
  readonly settings: Effect.Effect<ServerSettings, ServerSettingsError>;
  readonly timeoutMs?: number;
  readonly spacingMs?: number;
  readonly maxConcurrent?: number;
  readonly now?: () => number;
  /** An empty private folder for the provider process, removed when the scope closes. */
  readonly emptyFolder?: Effect.Effect<string, TextGenerationError, Scope.Scope>;
}

const ALLOWED = new Set<string>(TERMINAL_COMMAND_AI_PROVIDERS);

/**
 * The first model of the text generation chain that may serve terminal suggestions: the set
 * model, else the model most recently successful in any thread. The router still falls back
 * from the set model to the recent one if it fails.
 */
export function terminalSuggestionModel(
  settings: ServerSettings,
  recent?: ModelSelection | null,
): ModelSelection | null {
  return (
    [settings.textGenerationModelSelection, recent].find(
      (selection): selection is ModelSelection => !!selection && ALLOWED.has(selection.provider),
    ) ?? null
  );
}

const privateEmptyFolder = Effect.acquireRelease(
  // mkdtemp creates the folder with mode 0700.
  Effect.tryPromise({
    try: () => mkdtemp(path.join(tmpdir(), "bigbud-suggest-")),
    catch: () =>
      new TextGenerationError({
        operation: "generateTerminalCommandSuggestion",
        detail: "Could not create a private folder.",
      }),
  }),
  (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
);

/**
 * The client already waits a second between requests per terminal; this check only stops a
 * misbehaving client, so it allows for network jitter and lookup time.
 */
const SPACING_TOLERANCE_MS = 250;

/** A timeout is `null`; only the fact is logged. */
function timedOutAsNull(result: Option.Option<string | null>): Effect.Effect<string | null> {
  return Option.isSome(result)
    ? Effect.succeed(result.value)
    : Effect.logDebug("terminal command suggestion timed out").pipe(Effect.as(null));
}

/** Every failure is `null`. Only its kind is logged: never the line, context or provider text. */
function failedAsNull(cause: Cause.Cause<unknown>): Effect.Effect<null> {
  const kind = Cause.hasInterrupts(cause) ? "interrupted" : failureKind(cause);
  return Effect.logDebug("terminal command suggestion failed", { kind }).pipe(Effect.as(null));
}

function failureKind(cause: Cause.Cause<unknown>): string {
  const error = Cause.squash(cause);
  return typeof error === "object" && error !== null && "_tag" in error
    ? String(error._tag)
    : "defect";
}

export const makeCommandSuggestionAi = Effect.fn("makeCommandSuggestionAi")(function* (
  deps: CommandSuggestionAiDeps,
) {
  const now = deps.now ?? Date.now;
  const spacingMs = deps.spacingMs ?? 1_000;
  const inFlight = yield* FiberMap.make<string, string | null>();
  const permits = yield* Semaphore.make(deps.maxConcurrent ?? 2);
  const cache = new BoundedTtlCache<string | null>(64, 10 * 60_000, now);
  const lastDispatch = new Map<string, number>();
  const emptyFolder = deps.emptyFolder ?? privateEmptyFolder;

  const contextFor = Effect.fn("CommandSuggestionAi.context")(function* (
    input: TerminalCommandSuggestionAiInput,
    settings: ServerSettings,
  ) {
    const commandContext = deps.terminalManager.commandContext;
    if (!commandContext) return undefined;
    const pane = yield* commandContext(input);
    // Decision 12: with history suggestions off, no stored command is read or sent.
    const recentCommands =
      isTerminalCommandHistoryEnabled(settings) && deps.history
        ? yield* deps.history.recent(pane.scope, TERMINAL_COMMAND_AI_RECENT_COMMANDS)
        : [];
    return buildCommandSuggestionContext({ line: input.line, pane, recentCommands });
  });

  const spaced = (key: string, at: number) => {
    const last = lastDispatch.get(key);
    if (last !== undefined && at - last < spacingMs - SPACING_TOLERANCE_MS) return false;
    if (lastDispatch.size > 256)
      for (const [pane, time] of lastDispatch)
        if (at - time >= spacingMs) lastDispatch.delete(pane);
    lastDispatch.set(key, at);
    return true;
  };

  const generate = Effect.fn("CommandSuggestionAi.generate")(function* (
    input: TerminalCommandSuggestionAiInput,
  ) {
    // Taken on arrival, before the settings, pane and history lookups.
    const arrivedAt = now();
    const settings = yield* deps.settings;
    const model = terminalSuggestionModel(settings, yield* recentSuccessfulModel);
    const run = deps.textGeneration.generateTerminalCommandSuggestion;
    if (!settings.terminalCommandAiSuggestions || !model || !run) return null;
    if (!isLongEnoughForAiSuggestion(input.line)) return null;
    const context = yield* contextFor(input, settings);
    if (!context) return null;
    const key = createHash("sha256").update(JSON.stringify({ model, context })).digest("hex");
    const cached = cache.get(key);
    if (cached) return cached.value;
    if (!spaced(JSON.stringify([input.threadId, input.terminalId]), arrivedAt)) return null;
    const result = yield* permits.withPermits(1)(
      Effect.scoped(
        Effect.flatMap(emptyFolder, (cwd) =>
          run({
            cwd,
            context,
            modelSelection: model,
            fallbackAfterMs: Math.round((deps.timeoutMs ?? 10_000) * 0.55),
          }),
        ),
      ),
    );
    const suffix = commandSuggestionSuffix(input.line, result.command);
    cache.set(key, suffix);
    return suffix;
  });

  const suggest = (input: TerminalCommandSuggestionAiInput) =>
    Effect.gen(function* () {
      const bounded = generate(input).pipe(
        Effect.timeoutOption(Duration.millis(deps.timeoutMs ?? 10_000)),
        Effect.flatMap(timedOutAsNull),
        Effect.catchCause(failedAsNull),
      );
      // A newer request for the same terminal interrupts this one.
      const fiber = yield* FiberMap.run(
        inFlight,
        JSON.stringify([input.threadId, input.terminalId]),
        bounded,
      );
      const exit = yield* Fiber.await(fiber).pipe(Effect.onInterrupt(() => Fiber.interrupt(fiber)));
      return exit._tag === "Success" ? exit.value : null;
    });

  return { suggest } satisfies CommandSuggestionAiShape;
});
