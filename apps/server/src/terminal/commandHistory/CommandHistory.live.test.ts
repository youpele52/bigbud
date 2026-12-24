import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeSqliteClient from "../../persistence/NodeSqliteClient.ts";
import Migration0220 from "../../persistence/Migrations/220_TerminalCommandHistory.ts";
import { makeCommandHistoryStore, type CommandHistoryOptions } from "./CommandHistory.live.ts";

const withStore = <A, E>(
  options: CommandHistoryOptions,
  body: (
    store: ReturnType<typeof makeCommandHistoryStore>,
    sql: SqlClient.SqlClient,
  ) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* Migration0220;
    return yield* body(makeCommandHistoryStore(sql, options), sql);
  }).pipe(Effect.provide(NodeSqliteClient.layerMemory()));

const screen = (scope: string, command: string, cwd?: string) =>
  ({ scope, command, cwd, source: "screen" }) as const;

describe("CommandHistory store", () => {
  it.effect("upserts per scope, newest first, and keeps scopes apart", () =>
    withStore({}, (store, sql) =>
      Effect.gen(function* () {
        for (const command of ["ls", "git status", "ls"])
          assert.isTrue(yield* store.record(screen("local", command, "/a")));
        yield* store.record(screen("ssh:host", "uptime"));
        assert.deepEqual((yield* store.list("local")).full, ["ls", "git status"]);
        assert.deepEqual((yield* store.list("ssh:host")).full, ["uptime"]);
        const [row] = yield* sql<{ use_count: number; cwd: string | null }>`
          SELECT use_count, cwd FROM terminal_command_history WHERE command = 'ls'`;
        assert.deepEqual(row, { use_count: 2, cwd: "/a" });
        assert.deepEqual(yield* store.recent("local", 1), ["ls"]);
      }),
    ),
  );

  it.effect("refuses ineligible commands without touching the revision", () =>
    withStore({}, (store) =>
      Effect.gen(function* () {
        const before = store.revision("local");
        for (const command of [" ls", "a\nb", "x".repeat(1025), "export API_KEY=abcdef123456"])
          assert.isFalse(yield* store.record(screen("local", command)));
        assert.equal(store.revision("local"), before);
        assert.deepEqual((yield* store.list("local")).full, []);
      }),
    ),
  );

  it.effect("sends only what changed while the ring covers the gap", () =>
    withStore({ ringSize: 3 }, (store) =>
      Effect.gen(function* () {
        yield* store.record(screen("local", "one"));
        const first = yield* store.list("local");
        assert.deepEqual(first.full, ["one"]);
        assert.deepEqual(yield* store.list("local", first.revision), {
          revision: first.revision,
        });
        yield* store.record(screen("local", "two"));
        yield* store.record(screen("local", "one"));
        const delta = yield* store.list("local", first.revision);
        assert.deepEqual(delta.changed, ["one", "two"]);
        assert.isUndefined(delta.full);
        for (const command of ["a", "b", "c"]) yield* store.record(screen("local", command));
        const covered = yield* store.list("local", delta.revision);
        assert.deepEqual(covered.changed, ["c", "b", "a"]);
        for (const command of ["d", "e", "f", "g"]) yield* store.record(screen("local", command));
        // The ring of three no longer reaches back to the client's revision.
        const overflow = yield* store.list("local", covered.revision);
        assert.isUndefined(overflow.changed);
        assert.deepEqual(overflow.full, ["g", "f", "e", "d", "c", "b", "a", "one", "two"]);
      }),
    ),
  );

  it.effect("starts a new generation on restart and on clear", () =>
    withStore({}, (store) =>
      Effect.gen(function* () {
        yield* store.record(screen("local", "ls"));
        const known = store.revision("local");
        store.restart();
        assert.notEqual(store.revision("local"), known);
        assert.deepEqual((yield* store.list("local", known)).full, ["ls"]);
        const beforeClear = store.revision("local");
        assert.equal(yield* store.clear(), 1);
        assert.notEqual(store.revision("local"), beforeClear);
        assert.deepEqual((yield* store.list("local", beforeClear)).full, []);
        assert.deepEqual((yield* store.list("local", "garbage")).full, []);
      }),
    ),
  );

  it.effect("prunes the oldest rows per scope and overall without changing revisions", () => {
    let clock = 1_000;
    return withStore(
      { scopeMaxRows: 3, totalMaxRows: 4, pruneIntervalMs: 0, now: () => (clock += 10) },
      (store, sql) =>
        Effect.gen(function* () {
          for (const command of ["a", "b", "c", "d"]) yield* store.record(screen("one", command));
          assert.deepEqual((yield* store.list("one")).full, ["d", "c", "b"]);
          const revision = store.revision("one");
          for (const command of ["x", "y"]) yield* store.record(screen("two", command));
          const [{ count = 0 } = {}] = yield* sql<{ count: number }>`
            SELECT count(*) AS count FROM terminal_command_history`;
          assert.equal(count, 4);
          assert.deepEqual((yield* store.list("one")).full, ["d", "c"]);
          assert.equal(store.revision("one"), revision);
        }),
    );
  });

  it.effect("prunes at most once per interval per scope", () => {
    let clock = 5_000;
    return withStore({ scopeMaxRows: 1, pruneIntervalMs: 60_000, now: () => clock }, (store) =>
      Effect.gen(function* () {
        for (const command of ["a", "b", "c"]) yield* store.record(screen("local", command));
        assert.deepEqual((yield* store.list("local")).full, ["c", "b", "a"]);
        clock += 60_000;
        yield* store.record(screen("local", "d"));
        assert.deepEqual((yield* store.list("local")).full, ["d"]);
      }),
    );
  });

  it.effect("a clear during a record makes clients take a full list again", () => {
    let clearing: (() => void) | undefined;
    let cleared = "";
    let at = 0;
    return withStore(
      {
        now: () => {
          clearing?.();
          return ++at;
        },
      },
      (store) =>
        Effect.gen(function* () {
          yield* store.record(screen("local", "before"));
          const known = (yield* store.list("local")).revision;
          // Stands in for a clear's restart landing between the record's start and its commit.
          clearing = () => {
            clearing = undefined;
            store.restart();
            cleared = store.revision("local");
          };
          yield* store.record(screen("local", "raced"));
          // A client that listed right after the clear never gets the raced command as a change.
          const fromCleared = yield* store.list("local", cleared);
          assert.isUndefined(fromCleared.changed);
          assert.deepEqual(fromCleared.full, ["raced", "before"]);
          const after = yield* store.list("local", known);
          assert.isUndefined(after.changed);
        }),
    );
  });
});
