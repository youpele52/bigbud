import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import type { TerminalSessionState } from "../Layers/Manager.types.ts";
import { CommandHistoryError, type CommandHistoryRecordInput } from "./CommandHistory.ts";
import { makeCommandHistorySink } from "./CommandHistory.sink.ts";

const session = { executionTargetId: "ssh:host" } as TerminalSessionState;

it.effect("records marker commands under the session's scope only while enabled", () =>
  Effect.gen(function* () {
    let enabled = true;
    const recorded: CommandHistoryRecordInput[] = [];
    const sink = makeCommandHistorySink({
      enabled: () => enabled,
      record: (input) => Effect.sync(() => recorded.push(input) > 0),
    });
    yield* sink.record(session, "ls -la", "/srv");
    enabled = false;
    yield* sink.record(session, "pwd", undefined);
    assert.deepEqual(recorded, [
      { scope: "ssh:host", command: "ls -la", cwd: "/srv", source: "shell-integration" },
    ]);
  }),
);

it.effect("swallows storage failures so terminal output never fails", () =>
  Effect.gen(function* () {
    const sink = makeCommandHistorySink({
      enabled: () => true,
      record: () => Effect.fail(new CommandHistoryError({ operation: "record" })),
    });
    const exit = yield* Effect.exit(sink.record(session, "ls", undefined));
    assert.equal(exit._tag, "Success");
  }),
);
