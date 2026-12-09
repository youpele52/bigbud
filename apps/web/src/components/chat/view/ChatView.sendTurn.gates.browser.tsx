import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import {
  SendHarness,
  createSendControl,
  installSendApi,
} from "./ChatView.sendTurn.browser-helpers";
import { recentId, resetProjectGateStore } from "./ThreadProjectGate.test-helpers";
import { useComposerDraftStore } from "../../../stores/composer";
import {
  makeImage,
  resetComposerDraftStore,
} from "../../../stores/composer/composer.store.test.utils";
import { useStore } from "../../../stores/main";
import { resetWsConnectionStateForTests } from "../../../rpc/wsConnectionState";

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
const draft = () => useComposerDraftStore.getState().draftsByThreadId[recentId];

it("restores text and attachments when the running-turn queue refuses the prompt", async () => {
  const api = await installSendApi();
  useComposerDraftStore
    .getState()
    .addImage(
      recentId,
      makeImage({ id: "queued-image", previewUrl: "data:image/png;base64,AQ==" }),
    );
  const selected = {
    cwd: "/repo/B",
    branch: "B",
    name: "B",
    repository: "/repo/.git",
    identity: "4:2",
    executionTargetId: "local",
  };
  const projectId = useStore.getState().threads.find((thread) => thread.id === recentId)!.projectId;
  useStore.setState((state) => ({
    projects: state.projects.map((project) =>
      project.id === projectId ? { ...project, cwd: "/repo" } : project,
    ),
  }));
  const list = vi.fn(async () => ({
    local: true,
    repository: selected.repository,
    checkoutPath: "/repo",
    linkedCount: 1,
    entries: [
      {
        ...selected,
        path: selected.cwd,
        head: "head-B",
        main: false,
        bare: false,
        locked: null,
        prunable: null,
      },
    ],
  }));
  Object.assign(api.api, { worktrees: { list } });
  useComposerDraftStore.getState().setNextTurnWorkspace(recentId, selected);
  const submit = vi.fn(async () => "full" as const);
  const control = createSendControl();
  mounted = await render(
    <SendHarness
      threadId={recentId}
      control={control}
      overrides={{
        isSendBusy: true,
        shouldQueuePrompt: () => true,
        submitQueuedComposerPrompt: submit,
      }}
    />,
  );
  await control.onSend();
  expect(submit).toHaveBeenCalledWith(
    expect.objectContaining({
      text: "Original follow-up",
      nextTurnWorkspace: selected,
      attachments: [expect.objectContaining({ type: "image" })],
    }),
  );
  expect(api.dispatchCommand).not.toHaveBeenCalled();
  expect(draft()).toMatchObject({ prompt: "Original follow-up", images: [{ id: "queued-image" }] });
});

it.each([
  { text: "and now", switchWorktree: true },
  { text: "Original follow-up", switchWorktree: true },
  { text: "Original follow-up", switchWorktree: false },
])(
  "reconciles an accepted receipt for $text with switch=$switchWorktree",
  async ({ text, switchWorktree }) => {
    const fixture = await installSendApi();
    const projectId = useStore
      .getState()
      .threads.find((thread) => thread.id === recentId)!.projectId;
    useStore.setState((state) => ({
      projects: state.projects.map((project) =>
        project.id === projectId ? { ...project, cwd: "/repo" } : project,
      ),
    }));
    const control = createSendControl();
    mounted = await render(<SendHarness threadId={recentId} control={control} />);
    await control.onSend();
    const first = fixture.dispatchCommand.mock.calls[0]?.[0];
    if (first?.type !== "thread.turn.start") throw new Error("Expected original turn");
    fixture.getCommandOutcome.mockResolvedValue({
      status: "accepted",
      commandId: first.commandId,
      aggregateKind: "thread",
      aggregateId: recentId,
      acceptedAt: first.createdAt,
      resultSequence: 11,
      serverEpoch: "test-server",
      canonicalRevision: 11,
    });
    const selected = {
      cwd: "/repo-dummy",
      name: "repo-dummy",
      branch: "dummy",
      repository: "/repo/.git",
      identity: "4:2",
      executionTargetId: "local",
    };
    Object.assign(fixture.api, {
      worktrees: {
        list: async () => ({
          local: true,
          repository: selected.repository,
          entries: [{ ...selected, path: selected.cwd, bare: false, locked: null, prunable: null }],
        }),
      },
    });
    if (switchWorktree) useComposerDraftStore.getState().setNextTurnWorkspace(recentId, selected);
    useComposerDraftStore.getState().setPrompt(recentId, text);
    await vi.waitFor(() => expect(control.input?.promptRef.current).toBe(text));
    await control.onSend();
    expect(fixture.getCommandOutcome).toHaveBeenCalledWith({ commandId: first.commandId });
    expect(draft()?.prompt ?? "").toBe(switchWorktree ? "" : text);
    if (!switchWorktree) {
      expect(fixture.dispatchCommand).toHaveBeenCalledTimes(1);
      return;
    }
    expect(fixture.dispatchCommand).toHaveBeenCalledTimes(2);
    const second = fixture.dispatchCommand.mock.calls[1]?.[0];
    expect(second).toMatchObject({
      type: "thread.turn.start",
      message: { text },
      nextTurnWorkspace: selected,
    });
    expect(second?.commandId).not.toBe(first.commandId);
  },
);

it("queues a stale-worktree prompt from the verified main checkout", async () => {
  const fixture = await installSendApi();
  const projectId = useStore.getState().threads.find((thread) => thread.id === recentId)!.projectId;
  useStore.setState((state) => ({
    projects: state.projects.map((project) =>
      project.id === projectId ? { ...project, cwd: "/repo" } : project,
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
  const main = {
    cwd: "/repo",
    name: "repo",
    branch: "main-live",
    repository: "/repo/.git",
    identity: "main-identity",
    executionTargetId: "local",
  };
  useComposerDraftStore.getState().setNextTurnWorkspace(recentId, selected);
  Object.assign(fixture.api, {
    worktrees: {
      list: async ({ selectedPath }: { readonly selectedPath?: string }) => ({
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
      }),
    },
  });
  const submit = vi.fn(async () => "queued" as const);
  const control = createSendControl();
  mounted = await render(
    <SendHarness
      threadId={recentId}
      control={control}
      overrides={{
        isSendBusy: true,
        shouldQueuePrompt: () => true,
        submitQueuedComposerPrompt: submit,
      }}
    />,
  );
  await control.onSend();
  expect(submit).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ text: "Original follow-up", nextTurnWorkspace: main }),
  );
  expect(fixture.dispatchCommand).not.toHaveBeenCalled();
});

it("queues while a provider request is pending even when the thread appears idle", async () => {
  const api = await installSendApi();
  const submit = vi.fn(async () => "queued" as const);
  const control = createSendControl();
  mounted = await render(
    <SendHarness
      threadId={recentId}
      control={control}
      overrides={{ hasPendingProviderRequest: true, submitQueuedComposerPrompt: submit }}
    />,
  );
  await control.onSend();
  expect(submit).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ text: "Original follow-up" }),
  );
  expect(api.dispatchCommand).not.toHaveBeenCalled();
  expect(draft()?.prompt ?? "").toBe("");
});

it.each([false, true])("only clears a plan follow-up after accepted=%s", async (accepted) => {
  const api = await installSendApi();
  const submit = vi.fn(async () => accepted);
  const control = createSendControl();
  mounted = await render(
    <SendHarness
      threadId={recentId}
      control={control}
      overrides={{
        showPlanFollowUpPrompt: true,
        activeProposedPlan: {
          id: "plan-1",
          planMarkdown: "# Plan",
          turnId: null,
          createdAt: "2026-11-09T00:00:00.000Z",
          updatedAt: "2026-11-09T00:00:00.000Z",
          implementedAt: null,
          implementationThreadId: null,
        },
        onSubmitPlanFollowUp: submit,
      }}
    />,
  );
  await control.onSend();
  expect(submit).toHaveBeenCalledOnce();
  expect(draft()?.prompt ?? "").toBe(accepted ? "" : "Original follow-up");
  expect(api.dispatchCommand).not.toHaveBeenCalled();
});

it("reports an unloaded shell project without dropping the shell draft", async () => {
  const api = await installSendApi();
  const control = createSendControl();
  mounted = await render(
    <SendHarness
      threadId={recentId}
      control={control}
      overrides={{ isComposerShellMode: true, activeProject: undefined }}
    />,
  );
  await control.onSend();
  expect(api.dispatchCommand).not.toHaveBeenCalled();
  expect(draft()?.prompt).toBe("Original follow-up");
  expect(useStore.getState().threads.find((thread) => thread.id === recentId)?.error).toContain(
    "project is not loaded",
  );
});
