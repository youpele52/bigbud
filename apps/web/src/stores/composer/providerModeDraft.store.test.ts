import { ThreadId } from "@bigbud/contracts";
import { afterEach, describe, expect, it } from "vitest";

import { readValidProviderModeDraft, useProviderModeDraftStore } from "./providerModeDraft.store";

const threadId = ThreadId.make("draft-thread");
const draft = {
  provider: "devin",
  selection: { mode: { option: "smart" } },
  runtimeMode: "approval-required" as const,
  interactionMode: "default" as const,
};

afterEach(() => useProviderModeDraftStore.setState({ byThreadId: {} }));

describe("provider mode drafts", () => {
  it("applies only to the same provider and the same legacy values", () => {
    useProviderModeDraftStore.getState().setDraft(threadId, draft);
    expect(readValidProviderModeDraft(threadId, draft)).toEqual(draft);
    expect(readValidProviderModeDraft(threadId, { ...draft, provider: "cursor" })).toBeUndefined();
    expect(
      readValidProviderModeDraft(threadId, { ...draft, interactionMode: "plan" }),
    ).toBeUndefined();
  });

  it("restores the original provider after a switch", () => {
    const store = useProviderModeDraftStore.getState();
    store.setDraft(threadId, draft);
    const other = { ...draft, provider: "cursor", selection: { mode: { option: "ask" } } };
    store.setDraft(threadId, other);
    expect(readValidProviderModeDraft(threadId, draft)).toEqual(draft);
    expect(readValidProviderModeDraft(threadId, other)).toEqual(other);
  });

  it("clears a thread's draft", () => {
    const store = useProviderModeDraftStore.getState();
    store.setDraft(threadId, draft);
    store.setDraft(threadId, null);
    expect(readValidProviderModeDraft(threadId, draft)).toBeUndefined();
  });
});
