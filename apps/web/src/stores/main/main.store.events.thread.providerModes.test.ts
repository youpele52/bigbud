import { ThreadId } from "@bigbud/contracts";
import { describe, expect, it } from "vitest";

import { applyOrchestrationEvent } from "./events.store";
import { makeEvent, makeState, makeThread } from "./main.store.test.helpers";

const threadId = ThreadId.make("thread-1");
const updatedAt = "2026-12-21T09:00:00.000Z";
const selection = { access: { option: "full-access" }, mode: { option: "plan" } };

describe("provider mode events", () => {
  it("applies a provider-modes-set event with its derived legacy values", () => {
    const next = applyOrchestrationEvent(
      makeState(makeThread()),
      makeEvent("thread.provider-modes-set", {
        threadId,
        selection,
        runtimeMode: "full-access",
        interactionMode: "plan",
        updatedAt,
      }),
    );
    expect(JSON.stringify(next)).toContain('"providerModeSelection"');
    expect(JSON.stringify(next)).toContain('"interactionMode":"plan"');
  });

  it("clears a stored selection when a legacy event changes its value", () => {
    const state = makeState(
      makeThread({
        providerModeSelection: selection,
        runtimeMode: "full-access",
        interactionMode: "plan",
      }),
    );
    const same = applyOrchestrationEvent(
      state,
      makeEvent("thread.runtime-mode-set", { threadId, runtimeMode: "full-access", updatedAt }),
    );
    expect(JSON.stringify(same)).toContain('"providerModeSelection":{');
    const changed = applyOrchestrationEvent(
      state,
      makeEvent("thread.interaction-mode-set", { threadId, interactionMode: "default", updatedAt }),
    );
    expect(JSON.stringify(changed)).toContain('"providerModeSelection":null');
  });
});
