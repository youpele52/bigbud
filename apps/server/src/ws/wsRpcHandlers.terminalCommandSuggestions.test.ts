import { WS_METHODS } from "@bigbud/contracts/constants/websocket.constant.ts";
import { TerminalSessionLookupError } from "@bigbud/contracts/workspace/terminal.ts";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import Migration0220 from "../persistence/Migrations/220_TerminalCommandHistory.ts";
import * as NodeSqliteClient from "../persistence/NodeSqliteClient.ts";
import { makeCommandHistoryStore } from "../terminal/commandHistory/CommandHistory.live.ts";
import { commandHistoryScopeKey } from "../terminal/commandHistory/CommandHistory.scope.ts";
import type { TerminalCommandContext } from "../terminal/Services/Manager.ts";
import { makeTerminalCommandSuggestionHandlers } from "./wsRpcHandlers.terminalCommandSuggestions.ts";

const pane = { threadId: "thread-1", terminalId: "default" };

function setup(context: Partial<TerminalCommandContext> = {}) {
  return Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* Migration0220;
    const state = { enabled: true, context: { ...base, ...context } as TerminalCommandContext };
    const store = makeCommandHistoryStore(sql, { enabled: () => state.enabled });
    const handlers = makeTerminalCommandSuggestionHandlers(
      {
        commandContext: (input) =>
          input.terminalId === pane.terminalId
            ? Effect.succeed(state.context)
            : Effect.fail(new TerminalSessionLookupError(input)),
      },
      store,
    );
    const record = (command: string, expectedGeneration?: string) =>
      handlers[WS_METHODS.terminalCommandHistoryRecord]({
        ...pane,
        command,
        ...(expectedGeneration ? { expectedGeneration } : {}),
      });
    const list = (knownRevision?: string) =>
      handlers[WS_METHODS.terminalCommandHistoryList]({
        ...pane,
        ...(knownRevision ? { knownRevision } : {}),
      });
    return { handlers, state, store, record, list };
  });
}

const base: TerminalCommandContext = {
  scope: "ssh:host-a",
  generation: "7",
  marked: false,
  executionTargetKind: "direct-ssh",
};

const run = <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
  effect.pipe(Effect.provide(NodeSqliteClient.layerMemory()));

describe("terminal command suggestion handlers", () => {
  it.effect("records screen-mode commands and lists them under a hashed scope key", () =>
    run(
      Effect.gen(function* () {
        const { record, list } = yield* setup({ cwd: "/srv" });
        assert.deepEqual(yield* record("make deploy", "7"), { accepted: true });
        const result = yield* list();
        assert.equal(result.scopeKey, commandHistoryScopeKey("ssh:host-a"));
        assert.notInclude(result.scopeKey, "host-a");
        assert.deepEqual(result.full, ["make deploy"]);
        assert.deepEqual(yield* list(result.revision), {
          scopeKey: result.scopeKey,
          revision: result.revision,
        });
      }),
    ),
  );

  it.effect("fails for unknown terminals", () =>
    run(
      Effect.gen(function* () {
        const { handlers } = yield* setup();
        const error = yield* Effect.flip(
          handlers[WS_METHODS.terminalCommandHistoryList]({ ...pane, terminalId: "gone" }),
        );
        assert.equal(error._tag, "TerminalSessionLookupError");
      }),
    ),
  );

  it.effect("refuses stale generations, marked sessions and ineligible commands", () =>
    run(
      Effect.gen(function* () {
        const { record, list, state } = yield* setup();
        assert.deepEqual(yield* record("ls", "6"), { accepted: false });
        assert.deepEqual(yield* record(" ls"), { accepted: false });
        state.context = { ...state.context, marked: true };
        assert.deepEqual(yield* record("ls", "7"), { accepted: false });
        assert.deepEqual((yield* list()).full, []);
      }),
    ),
  );

  it.effect("records and lists nothing while history suggestions are off", () =>
    run(
      Effect.gen(function* () {
        const { record, list, state } = yield* setup();
        yield* record("git status");
        state.enabled = false;
        assert.deepEqual(yield* record("git log"), { accepted: false });
        assert.deepEqual((yield* list()).full, []);
        state.enabled = true;
        assert.deepEqual((yield* list()).full, ["git status"]);
      }),
    ),
  );

  it.effect("clears every scope and offers no AI suggestion without the service", () =>
    run(
      Effect.gen(function* () {
        const { handlers, record, list } = yield* setup();
        yield* record("ls");
        const before = yield* list();
        assert.deepEqual(yield* handlers[WS_METHODS.terminalCommandHistoryClear]({}), {
          deleted: 1,
        });
        const after = yield* list(before.revision);
        assert.notEqual(after.revision, before.revision);
        assert.deepEqual(after.full, []);
        const ai = yield* handlers[WS_METHODS.terminalCommandSuggestionAi]({
          ...pane,
          line: "git ch",
          requestId: "r1",
        });
        assert.deepEqual(ai, { suffix: null });
      }),
    ),
  );

  it.effect("passes the AI service's suffix through", () =>
    Effect.gen(function* () {
      const handlers = makeTerminalCommandSuggestionHandlers({}, undefined, {
        suggest: (input) => Effect.succeed(input.line === "git ch" ? "eckout" : null),
      });
      const ask = (line: string) =>
        handlers[WS_METHODS.terminalCommandSuggestionAi]({ ...pane, line, requestId: "r" });
      assert.deepEqual(yield* ask("git ch"), { suffix: "eckout" });
      assert.deepEqual(yield* ask("ls"), { suffix: null });
    }),
  );
});
