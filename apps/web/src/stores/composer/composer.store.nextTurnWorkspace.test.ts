import { ProjectId, ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import type { NextTurnWorkspace } from "@bigbud/contracts/workspace/nextTurnWorkspace.ts";
import { describe, expect, it } from "vitest";
import { normalizeCurrentPersistedComposerDraftStoreState } from "./migration.store.ts";
import { partializeComposerDraftStoreState } from "./persistence.store.ts";
import { useComposerDraftStore } from "./composer.store.ts";
import { resetComposerDraftStore } from "./composer.store.test.utils.ts";

const threadId = ThreadId.makeUnsafe("next-turn-workspace-store");
const workspace: NextTurnWorkspace = {
  cwd: "/repo/worktrees/feature",
  name: "feature",
  branch: "feature",
  repository: "/repo/.git",
  identity: "1:2",
  executionTargetId: "local",
};

describe("composer next-turn workspace persistence", () => {
  it("keeps desired selection separate from cleared message draft content and rehydrates it", () => {
    resetComposerDraftStore();
    const store = useComposerDraftStore.getState();
    store.setNextTurnWorkspace(threadId, workspace);
    store.setPrompt(threadId, "unsent draft");
    store.clearComposerContent(threadId);

    const persisted = partializeComposerDraftStoreState(useComposerDraftStore.getState());
    expect(persisted.nextTurnWorkspaceByThreadId?.[threadId]).toEqual(workspace);
    expect(persisted.draftsByThreadId[threadId]).toBeUndefined();
    expect(
      normalizeCurrentPersistedComposerDraftStoreState(persisted).nextTurnWorkspaceByThreadId?.[
        threadId
      ],
    ).toEqual(workspace);
  });

  it("clears the desired selection only when explicitly reset", () => {
    resetComposerDraftStore();
    useComposerDraftStore.getState().setNextTurnWorkspace(threadId, workspace);
    useComposerDraftStore.getState().setNextTurnWorkspace(threadId, null);
    expect(useComposerDraftStore.getState().nextTurnWorkspaceByThreadId[threadId]).toBeUndefined();
  });

  it("moves a desired selection with a collided draft and clears it when that draft is removed", () => {
    resetComposerDraftStore();
    const nextThreadId = ThreadId.makeUnsafe("replacement-thread");
    const projectId = ProjectId.makeUnsafe("project");
    const store = useComposerDraftStore.getState();
    store.setProjectDraftThreadId(projectId, threadId);
    store.setNextTurnWorkspace(threadId, workspace);
    store.replaceCollidingDraftThread({
      threadId,
      nextThreadId,
      projectId,
      createdAt: "2026-12-08T12:00:00.000Z",
    });

    expect(useComposerDraftStore.getState().nextTurnWorkspaceByThreadId[threadId]).toBeUndefined();
    expect(useComposerDraftStore.getState().nextTurnWorkspaceByThreadId[nextThreadId]).toEqual(
      workspace,
    );
    useComposerDraftStore.getState().clearDraftThread(nextThreadId);
    expect(
      useComposerDraftStore.getState().nextTurnWorkspaceByThreadId[nextThreadId],
    ).toBeUndefined();
  });
});
