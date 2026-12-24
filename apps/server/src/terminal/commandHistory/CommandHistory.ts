import { Context, Data } from "effect";
import type * as Effect from "effect/Effect";

/** Where a stored command came from. */
export type CommandHistorySource = "shell-integration" | "screen";

export interface CommandHistoryRecordInput {
  /** The execution target the pane runs on, as the server knows it. */
  readonly scope: string;
  readonly command: string;
  readonly cwd?: string | undefined;
  readonly source: CommandHistorySource;
}

/**
 * `changed` (newest first) moves those commands to the front of the caller's cache; `full`
 * replaces it. Neither means the caller is up to date. Never both.
 */
export interface CommandHistoryList {
  readonly revision: string;
  readonly changed?: readonly string[];
  readonly full?: readonly string[];
}

/** Never carries a command or a database cause, so it is safe to log and send. */
export class CommandHistoryError extends Data.TaggedError("CommandHistoryError")<{
  readonly operation: "record" | "list" | "clear" | "recent";
}> {}

/**
 * Commands typed in bigbud terminals, kept locally per scope. Only eligible commands are
 * stored; nothing here ever logs a command.
 */
export interface CommandHistoryShape {
  /** The "Command suggestions from history" setting. */
  readonly enabled: () => boolean;
  /** Stores an eligible command; `false` when it was not eligible. */
  readonly record: (
    input: CommandHistoryRecordInput,
  ) => Effect.Effect<boolean, CommandHistoryError>;
  readonly list: (
    scope: string,
    knownRevision?: string,
  ) => Effect.Effect<CommandHistoryList, CommandHistoryError>;
  /** Deletes every stored command and starts a new revision generation for every scope. */
  readonly clear: () => Effect.Effect<number, CommandHistoryError>;
  /** The newest distinct commands of a scope, newest first. */
  readonly recent: (
    scope: string,
    count: number,
  ) => Effect.Effect<readonly string[], CommandHistoryError>;
  readonly revision: (scope: string) => string;
}

export class CommandHistory extends Context.Service<CommandHistory, CommandHistoryShape>()(
  "bigbud/terminal/commandHistory/CommandHistory",
) {}
