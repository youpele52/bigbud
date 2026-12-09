import { afterEach, beforeEach, expect, it } from "vitest";
import { render } from "vitest-browser-react";
import { ThreadProjectGate } from "./ThreadProjectGate";
import {
  SendHarness,
  createSendControl,
  installSendApi,
} from "./ChatView.sendTurn.browser-helpers";
import { otherId } from "./ThreadProjectGate.test-helpers";
import { useComposerDraftStore } from "../../../stores/composer";
import {
  makeImage,
  resetComposerDraftStore,
} from "../../../stores/composer/composer.store.test.utils";
import { useStore } from "../../../stores/main";

let mounted: Awaited<ReturnType<typeof render>> | undefined;
beforeEach(() => resetComposerDraftStore());
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

it("retains draft text, attachments, and desired selection when the selected target is refused", async () => {
  const fixture = await installSendApi();
  useStore.setState((state) => ({
    threads: state.threads.map((thread) =>
      thread.id === otherId
        ? { ...thread, workspaceExecutionTargetId: "ssh-target", executionTargetId: "ssh-target" }
        : thread,
    ),
  }));
  const selection = {
    cwd: "/workspace/worktrees/feature",
    name: "feature",
    branch: "feature",
    repository: "/workspace/.git",
    identity: "7:3",
    executionTargetId: "local" as const,
  };
  useComposerDraftStore.getState().setNextTurnWorkspace(otherId, selection);
  useComposerDraftStore
    .getState()
    .addImage(
      otherId,
      makeImage({ id: "preserved-image", previewUrl: "data:image/png;base64,AQ==" }),
    );

  const control = createSendControl();
  mounted = await render(
    <ThreadProjectGate
      projectId={useStore.getState().threads.find((thread) => thread.id === otherId)!.projectId}
    >
      <SendHarness threadId={otherId} control={control} />
    </ThreadProjectGate>,
  );
  await control.onSend();

  expect(fixture.dispatchCommand).not.toHaveBeenCalled();
  expect(useComposerDraftStore.getState().draftsByThreadId[otherId]?.prompt).toBe(
    "Other thread draft",
  );
  expect(useComposerDraftStore.getState().draftsByThreadId[otherId]?.images).toHaveLength(1);
  expect(useComposerDraftStore.getState().nextTurnWorkspaceByThreadId[otherId]).toEqual(selection);
});
