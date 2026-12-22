import {
  BUILT_IN_CHATS_PROJECT_ID,
  DEFAULT_RUNTIME_MODE,
  ProjectId,
  ThreadId,
} from "@bigbud/contracts";
import type { MaintenanceRepairDraft } from "@bigbud/contracts/server/maintenance.ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useComposerDraftStore } from "~/stores/composer/composer.store";
import { resetComposerDraftStore } from "~/stores/composer/composer.store.test.utils";
import { useStore } from "~/stores/main";
import { prepareRepairDraft } from "./maintenance.repairDraft";

const threadId = ThreadId.make("repair-thread");
const otherThreadId = ThreadId.make("other-draft");
const repair: MaintenanceRepairDraft = {
  threadId,
  title: "Fix the OpenCode update",
  prompt: "Find out why this update failed, then fix it.",
  modelSelection: { provider: "codex", model: "gpt-5" },
  modelNote: null,
};
const composer = () => useComposerDraftStore.getState();
const initialThreads = useStore.getState().threads;

beforeEach(() => {
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
  resetComposerDraftStore();
});
afterEach(() => {
  useStore.setState({ threads: initialThreads });
  vi.unstubAllGlobals();
});

describe("prepareRepairDraft", () => {
  it("creates one Chats draft and keeps another unsent Chats draft", async () => {
    composer().setProjectDraftThreadId(BUILT_IN_CHATS_PROJECT_ID, otherThreadId);
    composer().setPrompt(otherThreadId, "My unsent message");
    const sticky = composer().stickyModelSelectionByProvider;
    const stickyProvider = composer().stickyActiveProvider;

    expect(await prepareRepairDraft(repair)).toBe(threadId);

    expect(composer().getDraftThread(threadId)).toMatchObject({
      projectId: BUILT_IN_CHATS_PROJECT_ID,
      runtimeMode: DEFAULT_RUNTIME_MODE,
      worktreePath: null,
    });
    expect(composer().draftsByThreadId[threadId]).toMatchObject({
      prompt: repair.prompt,
      activeProvider: "codex",
    });
    expect(composer().draftsByThreadId[otherThreadId]?.prompt).toBe("My unsent message");
    expect(composer().projectDraftThreadIdByProjectId[BUILT_IN_CHATS_PROJECT_ID]).toBe(
      otherThreadId,
    );
    expect(composer().stickyModelSelectionByProvider).toEqual(sticky);
    expect(composer().stickyActiveProvider).toBe(stickyProvider);
  });

  it("opens an edited draft without changing its prompt or model", async () => {
    await prepareRepairDraft(repair);
    composer().setPrompt(threadId, "My edited prompt");
    composer().setModelSelection(threadId, { provider: "claudeAgent", model: "sonnet" });

    await prepareRepairDraft(repair);

    expect(composer().draftsByThreadId[threadId]).toMatchObject({
      prompt: "My edited prompt",
      activeProvider: "claudeAgent",
    });
  });

  it("leaves the model to the user when none is ready", async () => {
    await prepareRepairDraft({ ...repair, modelSelection: null });
    expect(composer().draftsByThreadId[threadId]).toMatchObject({
      prompt: repair.prompt,
      activeProvider: null,
    });
  });

  it("does not create a draft over a thread that was already sent", async () => {
    composer().setProjectDraftThreadId(ProjectId.make("project"), otherThreadId);
    useStore.setState({ threads: [{ id: threadId } as never] });
    expect(await prepareRepairDraft(repair)).toBe(threadId);
    expect(composer().getDraftThread(threadId)).toBeNull();
  });
});
