import { assert, it } from "@effect/vitest";
import { ThreadId } from "@bigbud/contracts/core/baseSchemas";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { migrateMaintenance } from "../maintenance/maintenance.fixture.ts";
import { layerMemory } from "../persistence/NodeSqliteClient.ts";
import { makeToolUpdateGate } from "./ToolUpdateGate.ts";

it.effect("restores holds and stopped sessions after a restart, and wakes queues once", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* migrateMaintenance;
    for (const [id, tool, state, held] of [
      ["waiting", "codex", "waiting_for_tool", '["codex"]'],
      ["installing", "claudeAgent", "installing", '["claudeAgent","cliProxy"]'],
      ["asking", "pi", "needs_approval", null],
    ] as const)
      yield* sql`INSERT INTO maintenance_operations(id,tool,evidence,state,plan,held,created,updated,expires)
        VALUES(${id},${tool},'e',${state},'{}',${held},0,0,0)`;
    yield* sql`INSERT INTO maintenance_stopped_sessions
      VALUES('chat','codex','{"native":1}','waiting',0)`;
    const gate = makeToolUpdateGate();
    yield* gate.restore(sql);
    assert.isTrue(gate.isHeld("codex"));
    assert.isFalse(gate.isLocked("codex"));
    assert.isTrue(gate.isLocked("cliProxy"));
    assert.isFalse(gate.isHeld("pi"));

    let woken = 0;
    gate.onRelease(Effect.sync(() => void woken++));
    yield* gate.release("installing");
    yield* gate.release("installing");
    assert.equal(woken, 1);
    assert.isFalse(gate.isHeld("claudeAgent"));

    const chat = ThreadId.make("chat");
    assert.deepEqual(gate.stoppedSession(chat)?.resumeCursor, { native: 1 });
    yield* gate.forgetStopped(chat);
    assert.isUndefined(gate.stoppedSession(chat));
    assert.isEmpty(yield* sql`SELECT 1 FROM maintenance_stopped_sessions`);
  }).pipe(Effect.provide(layerMemory())),
);
