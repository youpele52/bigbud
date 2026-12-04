import type { TerminalWorkActivity } from "@bigbud/contracts/workspace/terminal.activity.ts";
import { assert, it } from "@effect/vitest";
import { Effect } from "effect";

import { SqlitePersistenceMemory } from "../../persistence/Layers/Sqlite.ts";
import { makeTerminalActivity } from "./TerminalActivity.ts";

const layer = it.layer(SqlitePersistenceMemory);
const status = (revision: string, state: "working" | "needs-approval") => ({
  runtimeGeneration: "g1",
  revision,
  state,
});

layer("terminal agent status", (it) => {
  it.effect("publishes live status, replays the current set to late subscribers, and clears", () =>
    Effect.gen(function* () {
      const activity = yield* makeTerminalActivity();
      const early: TerminalWorkActivity[] = [];
      yield* activity.subscribe((item) => Effect.sync(() => early.push(item)));
      yield* activity.agentStatus("t", "pane", status("1", "working"));
      yield* activity.agentStatus("t", "pane", status("2", "needs-approval"));
      assert.deepStrictEqual(
        early.map((item) => item.agentStatus?.state),
        ["working", "needs-approval"],
      );

      const late: TerminalWorkActivity[] = [];
      yield* activity.subscribe((item) => Effect.sync(() => late.push(item)));
      assert.strictEqual(late.length, 1);
      assert.deepStrictEqual(late[0]?.agentStatus, status("2", "needs-approval"));
      assert.isUndefined(late[0]?.finished);
      assert.isTrue(late[0]?.agentStatusSnapshot);
      assert.isTrue(early.every((item) => item.agentStatusSnapshot === undefined));

      yield* activity.agentStatus("t", "pane", null);
      yield* activity.agentStatus("t", "pane", null);
      assert.strictEqual(late.at(-1)?.agentStatus, null);
      assert.strictEqual(late.length, 2);

      const after: TerminalWorkActivity[] = [];
      yield* activity.subscribe((item) => Effect.sync(() => after.push(item)));
      assert.strictEqual(after.length, 0);
    }),
  );
});

layer("terminal agent status sequence", (it) => {
  it.effect("keeps advancing across provider launches whose revisions restart", () =>
    Effect.gen(function* () {
      const activity = yield* makeTerminalActivity();
      const items: TerminalWorkActivity[] = [];
      yield* activity.subscribe((item) => Effect.sync(() => items.push(item)));
      yield* activity.agentStatus("t", "p", status("5", "working"));
      yield* activity.agentStatus("t", "p", status("1", "needs-approval"));
      const revisions = items.map((item) => BigInt(item.agentStatus?.revision ?? "0"));
      assert.isTrue(revisions[1]! > revisions[0]!);
    }),
  );
});
