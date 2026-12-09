import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { useComposerDraftStore } from "../../../stores/composer";
import {
  COMPOSER_DRAFT_STORAGE_KEY,
  COMPOSER_DRAFT_STORAGE_VERSION,
} from "../../../stores/composer/types.store";
import { partializeComposerDraftStoreState } from "../../../stores/composer/persistence.store";
import {
  makeImage,
  resetComposerDraftStore,
} from "../../../stores/composer/composer.store.test.utils";
import { useStore } from "../../../stores/main";
import { resetWsConnectionStateForTests } from "../../../rpc/wsConnectionState";
import {
  SendHarness,
  createSendControl,
  installSendApi,
} from "./ChatView.sendTurn.browser-helpers";
import { recentId, resetProjectGateStore } from "./ThreadProjectGate.test-helpers";

let mounted: Awaited<ReturnType<typeof render>> | undefined;
beforeEach(() => {
  localStorage.clear();
  resetProjectGateStore();
  resetComposerDraftStore();
  resetWsConnectionStateForTests();
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

it("rehydrates a stale worktree and sends once from the verified main checkout", async () => {
  const fixture = await installSendApi();
  const projectId = useStore.getState().threads.find((thread) => thread.id === recentId)!.projectId;
  useStore.setState((state) => ({
    projects: state.projects.map((project) =>
      project.id === projectId ? { ...project, cwd: "/repo" } : project,
    ),
    threads: state.threads.map((thread) =>
      thread.id === recentId ? { ...thread, worktreePath: "/repo/worktrees/removed" } : thread,
    ),
  }));
  const selected = {
    cwd: "/repo/worktrees/removed",
    name: "removed",
    branch: "feature",
    repository: "/repo/.git",
    identity: "old-identity",
    executionTargetId: "local",
  };
  const persistedDraft = partializeComposerDraftStoreState(useComposerDraftStore.getState());
  localStorage.setItem(
    COMPOSER_DRAFT_STORAGE_KEY,
    JSON.stringify({
      state: { ...persistedDraft, nextTurnWorkspaceByThreadId: { [recentId]: selected } },
      version: COMPOSER_DRAFT_STORAGE_VERSION,
    }),
  );
  resetComposerDraftStore();
  await useComposerDraftStore.persist.rehydrate();
  expect(useComposerDraftStore.getState().nextTurnWorkspaceByThreadId[recentId]).toEqual(selected);
  useComposerDraftStore
    .getState()
    .addImage(
      recentId,
      makeImage({ id: "preserved-after-reopen", previewUrl: "data:image/png;base64,AQ==" }),
    );

  const main = {
    cwd: "/repo",
    name: "repo",
    branch: "main-live",
    repository: "/repo/.git",
    identity: "main-identity",
    executionTargetId: "local",
  };
  const list = vi.fn(async ({ selectedPath }: { readonly selectedPath?: string }) => ({
    local: true,
    repository: main.repository,
    checkoutPath: main.cwd,
    selectedPath,
    selectedPathMissing: true,
    linkedCount: 0,
    entries: [
      {
        ...main,
        path: main.cwd,
        head: "head-main",
        main: true,
        bare: false,
        locked: null,
        prunable: null,
      },
    ],
  }));
  Object.assign(fixture.api, { worktrees: { list } });

  const control = createSendControl();
  mounted = await render(<SendHarness threadId={recentId} control={control} />);
  await control.onSend();
  expect(control.input?.activeProject?.cwd).toBe("/repo");
  expect(list).toHaveBeenCalledOnce();
  expect(useComposerDraftStore.getState().nextTurnWorkspaceByThreadId[recentId]).toEqual(main);
  expect(fixture.dispatchCommand).toHaveBeenCalledTimes(1);
  expect(fixture.dispatchCommand.mock.calls[0]?.[0]).toMatchObject({
    type: "thread.turn.start",
    nextTurnWorkspace: main,
    message: {
      text: "Original follow-up",
      attachments: [expect.objectContaining({ type: "image", name: "image.png" })],
    },
  });
  expect(
    useStore.getState().threads.find((thread) => thread.id === recentId)?.messages,
  ).toHaveLength(1);

  useComposerDraftStore.getState().setPrompt(recentId, "Following send");
  await vi.waitFor(() => expect(control.input?.promptRef.current).toBe("Following send"));
  await control.onSend();
  expect(fixture.dispatchCommand).toHaveBeenCalledTimes(2);
  expect(fixture.dispatchCommand.mock.calls[1]?.[0]).toMatchObject({
    type: "thread.turn.start",
    nextTurnWorkspace: main,
    message: { text: "Following send" },
  });
});
