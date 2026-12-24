import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "../core/baseSchemas";

/** Longest command bigbud stores, shows or sends; longer lines are never recorded. */
export const TERMINAL_COMMAND_MAX_CHARS = 1024;
/** A full history list holds at most this many distinct commands, newest first... */
export const TERMINAL_COMMAND_HISTORY_LIST_MAX = 1000;
/** ...and at most this many UTF-8 bytes. */
export const TERMINAL_COMMAND_HISTORY_LIST_MAX_BYTES = 262_144;
/** Recent upserts kept per scope so a client can catch up with only what changed. */
export const TERMINAL_COMMAND_HISTORY_DELTA_RING = 256;
/** Rows kept per scope and overall; the oldest are pruned first. */
export const TERMINAL_COMMAND_HISTORY_SCOPE_MAX_ROWS = 5000;
export const TERMINAL_COMMAND_HISTORY_TOTAL_MAX_ROWS = 50_000;
/** Longest AI suffix the server accepts. */
export const TERMINAL_COMMAND_AI_SUFFIX_MAX_CHARS = 512;
/** Non-space characters a line needs before an AI suggestion is requested. */
export const TERMINAL_COMMAND_AI_MIN_CHARS = 3;
/** Commands from this scope included in an AI request (only while history suggestions are on). */
export const TERMINAL_COMMAND_AI_RECENT_COMMANDS = 5;
/**
 * Text generation providers used for AI command suggestions. OpenCode V2 and Cursor (Grok Build)
 * keep a session or history entry per request, so they are left out; other providers have no
 * text generation route.
 */
export const TERMINAL_COMMAND_AI_PROVIDERS = ["codex", "claudeAgent", "ohMyPi"] as const;

const TerminalIdSchema = TrimmedNonEmptyString.check(Schema.isMaxLength(128));
const TerminalCommand = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(TERMINAL_COMMAND_MAX_CHARS),
);
const HistoryRevision = Schema.String.check(Schema.isMaxLength(128));
const CommandList = Schema.Array(TerminalCommand).check(
  Schema.isMaxLength(TERMINAL_COMMAND_HISTORY_LIST_MAX),
);

const TerminalPaneInputFields = { threadId: TrimmedNonEmptyString, terminalId: TerminalIdSchema };

export const TerminalCommandHistoryListInput = Schema.Struct({
  ...TerminalPaneInputFields,
  knownRevision: Schema.optionalKey(HistoryRevision),
});
export type TerminalCommandHistoryListInput = typeof TerminalCommandHistoryListInput.Type;

/**
 * `changed` (newest first) moves those commands to the front of the client's cache; `full`
 * replaces it. Neither means the client is up to date. Never both.
 */
export const TerminalCommandHistoryListResult = Schema.Struct({
  scopeKey: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  revision: HistoryRevision,
  changed: Schema.optionalKey(CommandList),
  full: Schema.optionalKey(CommandList),
}).check(Schema.makeFilter(({ changed, full }) => changed === undefined || full === undefined));
export type TerminalCommandHistoryListResult = typeof TerminalCommandHistoryListResult.Type;

export const TerminalCommandHistoryRecordInput = Schema.Struct({
  ...TerminalPaneInputFields,
  command: TerminalCommand,
  expectedGeneration: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
});
export type TerminalCommandHistoryRecordInput = typeof TerminalCommandHistoryRecordInput.Type;

export const TerminalCommandHistoryRecordResult = Schema.Struct({ accepted: Schema.Boolean });
export type TerminalCommandHistoryRecordResult = typeof TerminalCommandHistoryRecordResult.Type;

export const TerminalCommandHistoryClearInput = Schema.Struct({});
export type TerminalCommandHistoryClearInput = typeof TerminalCommandHistoryClearInput.Type;

export const TerminalCommandHistoryClearResult = Schema.Struct({
  deleted: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});
export type TerminalCommandHistoryClearResult = typeof TerminalCommandHistoryClearResult.Type;

export const TerminalCommandSuggestionAiInput = Schema.Struct({
  ...TerminalPaneInputFields,
  line: TerminalCommand,
  requestId: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
});
export type TerminalCommandSuggestionAiInput = typeof TerminalCommandSuggestionAiInput.Type;

/** `null` for every failure, so nothing reaches the user as an error. */
export const TerminalCommandSuggestionAiResult = Schema.Struct({
  suffix: Schema.NullOr(
    Schema.String.check(Schema.isMaxLength(TERMINAL_COMMAND_AI_SUFFIX_MAX_CHARS)),
  ),
});
export type TerminalCommandSuggestionAiResult = typeof TerminalCommandSuggestionAiResult.Type;
