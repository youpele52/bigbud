import { ThreadId } from "@bigbud/contracts";
import { describe, expect, it } from "vitest";

import { applyOrchestrationEvent } from "./events.store";
import { syncServerReadModel } from "./helpers.snapshot.store";
import {
  makeEvent,
  makeReadModel,
  makeReadModelThread,
  makeState,
  makeThread,
} from "./main.store.test.helpers";
import type { AppState } from "./main.store";
import type { Thread } from "../../models/types";

const threadId = ThreadId.make("thread-1");
const parentThread = { threadId: ThreadId.make("parent-1"), title: "Parent" };
const updatedAt = "2026-12-22T09:00:00.000Z";
const selection = { access: { option: "full-access" } };

function threadOf(state: AppState) {
  return state.threads.find((thread) => thread.id === threadId);
}

function runtimeModeSet(accessSource?: "user" | "parent") {
  return makeEvent("thread.runtime-mode-set", {
    threadId,
    runtimeMode: "full-access",
    ...(accessSource ? { accessSource } : {}),
    updatedAt,
  });
}

function providerModesSet(accessSource?: "user" | "parent") {
  return makeEvent("thread.provider-modes-set", {
    threadId,
    selection,
    runtimeMode: "full-access",
    interactionMode: "default",
    ...(accessSource ? { accessSource } : {}),
    updatedAt,
  });
}

function child(overrides: Partial<Thread> = {}) {
  return makeState(makeThread({ parentThread, ...overrides }));
}

describe("child access follows parent", () => {
  it("unlinks a child when the user changes its access", () => {
    expect(threadOf(applyOrchestrationEvent(child(), runtimeModeSet("user")))).toMatchObject({
      runtimeMode: "full-access",
      accessFollowsParent: false,
    });
    expect(threadOf(applyOrchestrationEvent(child(), providerModesSet("user")))).toMatchObject({
      providerModeSelection: selection,
      accessFollowsParent: false,
    });
  });

  it("re-links a child when its parent's access is synced into it", () => {
    const unlinked = child({ accessFollowsParent: false });
    expect(threadOf(applyOrchestrationEvent(unlinked, runtimeModeSet("parent")))).toMatchObject({
      accessFollowsParent: true,
    });
    expect(threadOf(applyOrchestrationEvent(unlinked, providerModesSet("parent")))).toMatchObject({
      accessFollowsParent: true,
    });
  });

  it("keeps the flag for older events without an access source", () => {
    const unlinked = child({ accessFollowsParent: false });
    expect(threadOf(applyOrchestrationEvent(unlinked, runtimeModeSet()))).toMatchObject({
      runtimeMode: "full-access",
      accessFollowsParent: false,
    });
    expect(threadOf(applyOrchestrationEvent(unlinked, providerModesSet()))).toMatchObject({
      accessFollowsParent: false,
    });
  });

  it("leaves a thread without a parent unaffected", () => {
    const state = makeState(makeThread());
    for (const event of [runtimeModeSet(), providerModesSet()]) {
      const next = threadOf(applyOrchestrationEvent(state, event));
      expect(next?.runtimeMode).toBe("full-access");
      expect(next).not.toHaveProperty("accessFollowsParent");
      expect(next).not.toHaveProperty("parentThread");
    }
  });

  it("carries the projected flag from a snapshot and treats absent as following", () => {
    const unlinked = syncServerReadModel(
      makeState(makeThread()),
      makeReadModel(makeReadModelThread({ parentThread, accessFollowsParent: false })),
    );
    expect(threadOf(unlinked)).toMatchObject({ parentThread, accessFollowsParent: false });
    const following = syncServerReadModel(
      makeState(makeThread()),
      makeReadModel(makeReadModelThread({ parentThread })),
    );
    expect(threadOf(following)?.accessFollowsParent).toBeUndefined();
  });
});
