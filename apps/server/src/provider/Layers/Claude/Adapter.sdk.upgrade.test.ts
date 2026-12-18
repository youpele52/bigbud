import { assert, it } from "@effect/vitest";
import { Effect, Random } from "effect";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { claudeMcpDelivery } from "./Adapter.mcpDelivery.ts";
import { makeHarness, makeDeterministicRandomService } from "./Adapter.test.helpers.ts";
import { replayClaudeMessages } from "./Adapter.stream.subagents.test.helpers.ts";
import { sdkTaskNotificationFixture } from "./Adapter.sdk.fixtures.ts";

it("rechecks the same executable after upgrade, downgrade and failed probes", async () => {
  let version = "2.1.325";
  const probe = async () => ({ stdout: version, stderr: "" });
  const check = () => claudeMcpDelivery("same-path", {}, undefined, probe);
  assert.equal(await check(), "argv");
  version = "2.1.326 (Claude Code)";
  assert.equal(await check(), "initialize");
  version = "2.1.310";
  assert.equal(await check(), "argv");
  assert.equal(
    await claudeMcpDelivery("missing", {}, undefined, async () => {
      throw new Error("missing");
    }),
    "argv",
  );
});

it.effect("keeps truncated text but never reports an aborted final snapshot as successful", () => {
  const harness = makeHarness();
  return Effect.gen(function* () {
    const events = yield* replayClaudeMessages(
      harness,
      [
        {
          type: "assistant",
          aborted: true,
          parent_tool_use_id: null,
          uuid: "reply",
          session_id: "session",
          message: { id: "message", content: [{ type: "text", text: "partial" }] },
        },
        {
          type: "result",
          subtype: "success",
          is_error: false,
          errors: [],
          session_id: "session",
          uuid: "result",
        },
      ] as unknown as SDKMessage[],
      (e) => e.type === "turn.completed",
    );
    assert.equal(events.find((e) => e.type === "turn.completed")?.payload.state, "interrupted");
    assert.deepEqual(
      events.filter((e) => e.type === "content.delta").map((e) => e.payload.delta),
      ["partial"],
    );
  }).pipe(
    Effect.provideService(Random.Random, makeDeterministicRandomService()),
    Effect.provide(harness.layer),
  );
});

it.effect("keeps an unfinished task closed on resume without a new prompt", () => {
  const harness = makeHarness();
  return Effect.gen(function* () {
    const events = yield* replayClaudeMessages(
      harness,
      [
        {
          ...sdkTaskNotificationFixture(),
          status: "stopped" as const,
          reason: "unfinished_at_resume" as const,
          task_type: "local_agent",
        },
      ],
      (e) => e.type === "task.completed",
    );
    assert.equal(events.filter((e) => e.type === "turn.started").length, 1);
    assert.equal(events.find((e) => e.type === "task.completed")?.payload.status, "stopped");
  }).pipe(
    Effect.provideService(Random.Random, makeDeterministicRandomService()),
    Effect.provide(harness.layer),
  );
});
