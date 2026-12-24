import {
  TERMINAL_COMMAND_HISTORY_LIST_MAX,
  TERMINAL_COMMAND_HISTORY_SCOPE_MAX_ROWS,
  TERMINAL_COMMAND_HISTORY_TOTAL_MAX_ROWS,
} from "@bigbud/contracts/workspace/terminal.commandSuggestions.ts";
import {
  isEligibleTerminalCommand,
  isTerminalCommandHistoryEnabled,
} from "@bigbud/shared/terminalCommandHistory";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import { ServerSettingsService } from "../../ws/serverSettings.ts";
import {
  CommandHistory,
  CommandHistoryError,
  type CommandHistoryRecordInput,
  type CommandHistoryShape,
} from "./CommandHistory.ts";
import { makeCommandHistoryRevisions, withinListBytes } from "./CommandHistory.revisions.ts";

export interface CommandHistoryOptions {
  readonly enabled?: () => boolean;
  readonly now?: () => number;
  readonly scopeMaxRows?: number;
  readonly totalMaxRows?: number;
  /** Pruning runs at most once per this many milliseconds per scope. */
  readonly pruneIntervalMs?: number;
  readonly ringSize?: number;
}

/** SQLite-backed command history; `restart` starts a new revision generation. */
export function makeCommandHistoryStore(
  sql: SqlClient.SqlClient,
  options: CommandHistoryOptions = {},
): CommandHistoryShape & { readonly restart: () => void } {
  const now = options.now ?? Date.now;
  const scopeMaxRows = options.scopeMaxRows ?? TERMINAL_COMMAND_HISTORY_SCOPE_MAX_ROWS;
  const totalMaxRows = options.totalMaxRows ?? TERMINAL_COMMAND_HISTORY_TOTAL_MAX_ROWS;
  const pruneIntervalMs = options.pruneIntervalMs ?? 1000;
  const revisions = makeCommandHistoryRevisions(options.ringSize);
  const prunedAt = new Map<string, number>();
  // Strictly increasing, so two commands recorded in the same millisecond keep their order.
  let lastStamp = 0;
  const stamp = () => {
    lastStamp = Math.max(now(), lastStamp + 1);
    return new Date(lastStamp).toISOString();
  };
  const fail = (operation: CommandHistoryError["operation"]) =>
    Effect.mapError(() => new CommandHistoryError({ operation }));

  const prune = (scope: string) =>
    Effect.gen(function* () {
      const at = now();
      const last = prunedAt.get(scope);
      if (last !== undefined && at - last < pruneIntervalMs) return;
      prunedAt.set(scope, at);
      yield* sql`DELETE FROM terminal_command_history WHERE id IN (
          SELECT id FROM terminal_command_history WHERE scope = ${scope}
          ORDER BY last_used_at DESC LIMIT -1 OFFSET ${scopeMaxRows})`;
      yield* sql`DELETE FROM terminal_command_history WHERE id IN (
          SELECT id FROM terminal_command_history
          ORDER BY last_used_at DESC LIMIT -1 OFFSET ${totalMaxRows})`;
    });

  const record = (input: CommandHistoryRecordInput) =>
    Effect.gen(function* () {
      if (!isEligibleTerminalCommand(input.command)) return false;
      const generation = revisions.generation;
      const at = stamp();
      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`INSERT INTO terminal_command_history
              (scope, command, cwd, source, use_count, first_used_at, last_used_at)
            VALUES (${input.scope}, ${input.command}, ${input.cwd ?? null}, ${input.source},
              1, ${at}, ${at})
            ON CONFLICT (scope, command) DO UPDATE SET
              use_count = use_count + 1, last_used_at = excluded.last_used_at,
              cwd = excluded.cwd, source = excluded.source`;
          yield* prune(input.scope);
        }),
      );
      // A clear ran meanwhile: the row may or may not have survived it, so every client takes a
      // full list again rather than this command arriving as a change of the new generation.
      if (revisions.generation === generation) revisions.upserted(input.scope, input.command);
      else revisions.restart();
      return true;
    }).pipe(fail("record"));

  const newest = (scope: string, count: number) =>
    sql<{ command: string }>`SELECT command FROM terminal_command_history
      WHERE scope = ${scope} ORDER BY last_used_at DESC LIMIT ${count}`.pipe(
      Effect.map((rows) => rows.map((row) => row.command)),
    );

  return {
    enabled: options.enabled ?? (() => true),
    record,
    list: (scope, knownRevision) =>
      Effect.gen(function* () {
        // Read the revision first: a record racing this list makes the caller fetch it again.
        const revision = revisions.revision(scope);
        if (knownRevision === revision) return { revision };
        const changed =
          knownRevision === undefined ? undefined : revisions.changedSince(scope, knownRevision);
        if (changed) return { revision, changed };
        const full = yield* newest(scope, TERMINAL_COMMAND_HISTORY_LIST_MAX);
        return { revision, full: withinListBytes(full) };
      }).pipe(fail("list")),
    clear: () =>
      sql<{ count: number }>`SELECT count(*) AS count FROM terminal_command_history`.pipe(
        Effect.flatMap(([row]) =>
          sql`DELETE FROM terminal_command_history`.pipe(Effect.as(row?.count ?? 0)),
        ),
        sql.withTransaction,
        Effect.ensuring(Effect.sync(revisions.restart)),
        fail("clear"),
      ),
    recent: (scope, count) => newest(scope, Math.max(0, Math.floor(count))).pipe(fail("recent")),
    revision: revisions.revision,
    restart: revisions.restart,
  };
}

const makeCommandHistory = Effect.fn("makeCommandHistory")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const settings = Option.getOrUndefined(yield* Effect.serviceOption(ServerSettingsService));
  const current = () => settings?.currentSnapshot?.();
  const store = makeCommandHistoryStore(sql, {
    enabled: () => isTerminalCommandHistoryEnabled(current()?.settings),
  });
  let enabled = store.enabled();
  const unsubscribe = settings?.onSnapshotChange?.((snapshot) => {
    const next = isTerminalCommandHistoryEnabled(snapshot.settings);
    if (next === enabled) return;
    enabled = next;
    store.restart();
  });
  if (unsubscribe) yield* Effect.addFinalizer(() => Effect.sync(unsubscribe));
  const { restart: _restart, ...shape } = store;
  return CommandHistory.of(shape);
});

export const CommandHistoryLive = Layer.effect(CommandHistory, makeCommandHistory());
