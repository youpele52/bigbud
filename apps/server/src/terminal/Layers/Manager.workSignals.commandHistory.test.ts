import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { Effect } from "effect";

import { createManager, openInput, restartInput, waitFor } from "./Manager.test.helpers";
import type { TerminalCommandHistorySink } from "./Manager.workSignals.ts";

function recordingHistory() {
  const recorded: Array<{ command: string; cwd: string | undefined }> = [];
  const sink: TerminalCommandHistorySink = {
    record: (_session, command, cwd) => Effect.sync(() => void recorded.push({ command, cwd })),
  };
  return { sink, recorded };
}

it.layer(NodeServices.layer, { excludeTestServices: true })(
  "TerminalManager command history from tagged markers",
  (it) => {
    it.effect("records full commands with their prompt's folder, without an activity sink", () =>
      Effect.gen(function* () {
        const history = recordingHistory();
        const { manager, ptyAdapter } = yield* createManager(5, {
          commandHistorySink: history.sink,
        });
        yield* manager.open(openInput());
        const pane = { threadId: "thread-1", terminalId: "default" };
        const before = yield* manager.commandContext!(pane);
        assert.strictEqual(before.scope, "local");
        assert.strictEqual(before.executionTargetKind, "local");
        assert.strictEqual(before.marked, false);
        assert.strictEqual(before.cwd, undefined);
        const process = ptyAdapter.processes[0]!;
        process.emitData("\u001b]133;A;bb=1;native=none;cwd_url=/work/app;cwd_full=1\u0007$ ");
        process.emitData("\u001b]133;C;bb=1;cmdline_url=npm%20%20test;cmdline_full=1\u0007");
        process.emitData("\u001b]133;D;0\u0007");
        process.emitData("\u001b]133;C;bb=1;cmdline_url=cut\u0007");
        yield* waitFor(Effect.sync(() => history.recorded.length === 1));
        assert.deepEqual(history.recorded, [{ command: "npm  test", cwd: "/work/app" }]);
        const context = yield* manager.commandContext!(pane);
        assert.strictEqual(context.marked, true);
        assert.strictEqual(context.cwd, "/work/app");
      }),
    );

    it.effect("ignores foreign and untagged markers", () =>
      Effect.gen(function* () {
        const history = recordingHistory();
        const { manager, ptyAdapter } = yield* createManager(5, {
          commandHistorySink: history.sink,
        });
        yield* manager.open(openInput());
        const process = ptyAdapter.processes[0]!;
        process.emitData("\u001b]133;A\u0007\u001b]133;C;cmdline_url=ls;cmdline_full=1\u0007");
        yield* Effect.sleep("50 millis");
        assert.deepEqual(history.recorded, []);
        const context = yield* manager.commandContext!({
          threadId: "thread-1",
          terminalId: "default",
        });
        assert.strictEqual(context.marked, false);
      }),
    );
    it.effect("fails for unknown terminals and forgets markers on restart", () =>
      Effect.gen(function* () {
        const { manager, ptyAdapter } = yield* createManager(5, {
          commandHistorySink: recordingHistory().sink,
        });
        const missing = yield* Effect.flip(
          manager.commandContext!({ threadId: "thread-1", terminalId: "nope" }),
        );
        assert.strictEqual(missing._tag, "TerminalSessionLookupError");
        yield* manager.open(openInput());
        const pane = { threadId: "thread-1", terminalId: "default" };
        ptyAdapter.processes[0]!.emitData(
          "\u001b]133;A;bb=1;native=none;cwd_url=/a;cwd_full=1\u0007",
        );
        const marked = yield* manager.commandContext!(pane);
        assert.strictEqual(marked.marked, true);
        yield* manager.restart(restartInput());
        const restarted = yield* manager.commandContext!(pane);
        assert.strictEqual(restarted.marked, false);
        assert.strictEqual(restarted.cwd, undefined);
        assert.notStrictEqual(restarted.generation, marked.generation);
      }),
    );
  },
);
