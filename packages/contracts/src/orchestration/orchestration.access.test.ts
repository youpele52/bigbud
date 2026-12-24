import assert from "node:assert/strict";

import { it } from "@effect/vitest";
import { Schema } from "effect";

import { ClientOrchestrationCommand } from "./orchestration.commands.client";
import { ThreadRuntimeModeSetPayload } from "./orchestration.events.thread";
import { ThreadProviderModesSetPayload } from "./orchestration.events.providerModes";

const at = "2026-12-22T00:00:00.000Z";

it("decodes the follow-parent client command", () => {
  const command = Schema.decodeUnknownSync(ClientOrchestrationCommand)({
    type: "thread.access.follow-parent",
    commandId: "cmd-follow",
    threadId: "thread-child",
    createdAt: at,
  });
  assert.equal(command.type, "thread.access.follow-parent");
});

it("keeps older access events decoding without an access source", () => {
  const runtime = Schema.decodeUnknownSync(ThreadRuntimeModeSetPayload)({
    threadId: "thread-child",
    runtimeMode: "full-access",
    updatedAt: at,
  });
  assert.equal(runtime.accessSource, undefined);
  const modes = Schema.decodeUnknownSync(ThreadProviderModesSetPayload)({
    threadId: "thread-child",
    selection: {},
    runtimeMode: "approval-required",
    interactionMode: "default",
    accessSource: "parent",
    updatedAt: at,
  });
  assert.equal(modes.accessSource, "parent");
});

it("rejects an unknown access source", () => {
  assert.throws(() =>
    Schema.decodeUnknownSync(ThreadRuntimeModeSetPayload)({
      threadId: "thread-child",
      runtimeMode: "full-access",
      accessSource: "agent",
      updatedAt: at,
    }),
  );
});
