import { WS_METHODS } from "@bigbud/contracts/constants/websocket.constant.ts";
import {
  TerminalHistoryError,
  TerminalSessionLookupError,
  type TerminalError,
} from "@bigbud/contracts/workspace/terminal.ts";
import type {
  TerminalCommandHistoryClearInput,
  TerminalCommandHistoryClearResult,
  TerminalCommandHistoryListInput,
  TerminalCommandHistoryListResult,
  TerminalCommandHistoryRecordInput,
  TerminalCommandHistoryRecordResult,
  TerminalCommandSuggestionAiInput,
  TerminalCommandSuggestionAiResult,
} from "@bigbud/contracts/workspace/terminal.commandSuggestions.ts";
import { Effect, Option } from "effect";
import { observeRpcEffect } from "../observability/RpcInstrumentation";
import type { TerminalManagerShape } from "../terminal/Services/Manager.ts";
import {
  CommandHistory,
  type CommandHistoryError,
  type CommandHistoryShape,
} from "../terminal/commandHistory/CommandHistory.ts";
import { commandHistoryScopeKey } from "../terminal/commandHistory/CommandHistory.scope.ts";
import {
  CommandSuggestionAi,
  type CommandSuggestionAiShape,
} from "../terminal/commandSuggestions/CommandSuggestionAi.ts";

const attributes = { "rpc.aggregate": "terminal" } as const;

type Pane = { readonly threadId: string; readonly terminalId: string };

/** Spelled out so the WebSocket group layer does not have to infer it (TS2589). */
export interface TerminalCommandSuggestionHandlers {
  readonly [WS_METHODS.terminalCommandHistoryList]: (
    input: TerminalCommandHistoryListInput,
  ) => Effect.Effect<TerminalCommandHistoryListResult, TerminalError>;
  readonly [WS_METHODS.terminalCommandHistoryRecord]: (
    input: TerminalCommandHistoryRecordInput,
  ) => Effect.Effect<TerminalCommandHistoryRecordResult, TerminalError>;
  readonly [WS_METHODS.terminalCommandHistoryClear]: (
    input: TerminalCommandHistoryClearInput,
  ) => Effect.Effect<TerminalCommandHistoryClearResult, TerminalError>;
  readonly [WS_METHODS.terminalCommandSuggestionAi]: (
    input: TerminalCommandSuggestionAiInput,
  ) => Effect.Effect<TerminalCommandSuggestionAiResult>;
}

/** Never carries the command or a database cause. */
const historyError = (pane: Pane, operation: "read" | "truncate") => (_: CommandHistoryError) =>
  new TerminalHistoryError({ operation, threadId: pane.threadId, terminalId: pane.terminalId });

/**
 * Builds the handlers from a terminal manager and an optional history service. Without the
 * service (older layer wiring, tests), history is empty and records are refused.
 */
export function makeTerminalCommandSuggestionHandlers(
  terminalManager: Pick<TerminalManagerShape, "commandContext">,
  history: CommandHistoryShape | undefined,
  ai?: CommandSuggestionAiShape | undefined,
): TerminalCommandSuggestionHandlers {
  const context = (pane: Pane) =>
    terminalManager.commandContext?.(pane) ??
    Effect.fail(
      new TerminalSessionLookupError({ threadId: pane.threadId, terminalId: pane.terminalId }),
    );

  const list = (
    input: TerminalCommandHistoryListInput,
  ): Effect.Effect<TerminalCommandHistoryListResult, TerminalError> =>
    Effect.gen(function* () {
      const { scope } = yield* context(input);
      const scopeKey = commandHistoryScopeKey(scope);
      if (!history?.enabled())
        return { scopeKey, revision: history?.revision(scope) ?? "off", full: [] };
      const result = yield* history
        .list(scope, input.knownRevision)
        .pipe(Effect.mapError(historyError(input, "read")));
      return { scopeKey, ...result };
    });

  const record = (
    input: TerminalCommandHistoryRecordInput,
  ): Effect.Effect<TerminalCommandHistoryRecordResult, TerminalError> =>
    Effect.gen(function* () {
      const pane = yield* context(input);
      // Marked shells are recorded from their markers; a screen-mode report would double count.
      if (pane.marked || !history?.enabled()) return { accepted: false };
      if (input.expectedGeneration !== undefined && input.expectedGeneration !== pane.generation)
        return { accepted: false };
      const accepted = yield* history
        .record({ scope: pane.scope, command: input.command, cwd: pane.cwd, source: "screen" })
        .pipe(
          Effect.catch((error) =>
            Effect.logWarning("terminal command history record failed", {
              operation: error.operation,
            }).pipe(Effect.as(false)),
          ),
        );
      return { accepted };
    });

  const clear = (
    _input: TerminalCommandHistoryClearInput,
  ): Effect.Effect<TerminalCommandHistoryClearResult, TerminalError> =>
    (history?.clear() ?? Effect.succeed(0)).pipe(
      Effect.map((deleted) => ({ deleted })),
      Effect.mapError(historyError({ threadId: "", terminalId: "" }, "truncate")),
    );

  return {
    [WS_METHODS.terminalCommandHistoryList]: (input: TerminalCommandHistoryListInput) =>
      observeRpcEffect(WS_METHODS.terminalCommandHistoryList, list(input), attributes),
    [WS_METHODS.terminalCommandHistoryRecord]: (input: TerminalCommandHistoryRecordInput) =>
      observeRpcEffect(WS_METHODS.terminalCommandHistoryRecord, record(input), attributes),
    [WS_METHODS.terminalCommandHistoryClear]: (input: TerminalCommandHistoryClearInput) =>
      observeRpcEffect(WS_METHODS.terminalCommandHistoryClear, clear(input), attributes),
    // Without the service (older layer wiring, tests) there is never a suggestion.
    [WS_METHODS.terminalCommandSuggestionAi]: (input: TerminalCommandSuggestionAiInput) =>
      observeRpcEffect(
        WS_METHODS.terminalCommandSuggestionAi,
        (ai?.suggest(input) ?? Effect.succeed(null)).pipe(
          Effect.map((suffix): TerminalCommandSuggestionAiResult => ({ suffix })),
        ),
        attributes,
      ),
  };
}

/** Terminal command suggestion RPCs on the main WebSocket surface. */
export const makeWsRpcTerminalCommandSuggestionHandlers = (
  terminalManager: Pick<TerminalManagerShape, "commandContext">,
): Effect.Effect<TerminalCommandSuggestionHandlers> =>
  Effect.gen(function* () {
    const history = Option.getOrUndefined(yield* Effect.serviceOption(CommandHistory));
    const ai = Option.getOrUndefined(yield* Effect.serviceOption(CommandSuggestionAi));
    return makeTerminalCommandSuggestionHandlers(terminalManager, history, ai);
  });
