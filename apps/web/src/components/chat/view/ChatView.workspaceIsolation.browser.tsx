import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";
import { pendingThreadCreations } from "~/lib/threadMaterialization.admission";
import { resetWsConnectionStateForTests } from "~/rpc/wsConnectionState";
import { useComposerDraftStore } from "~/stores/composer";
import { resetComposerDraftStore } from "~/stores/composer/composer.store.test.utils";
import {
  SendHarness,
  createSendControl,
  installSendApi,
} from "./ChatView.sendTurn.browser-helpers";
import { recentId, resetProjectGateStore } from "./ThreadProjectGate.test-helpers";
import { rememberIsolation } from "./ChatView.workspaceIsolation";

beforeEach(() => {
  localStorage.clear();
  resetProjectGateStore();
  resetComposerDraftStore();
  resetWsConnectionStateForTests();
});
afterEach(async () => {
  await cleanup();
  rememberIsolation(recentId, false);
});

for (const provider of ["claudeAgent", "copilot"] as const) {
  it(`blocks an unconfirmed ${provider} first send without consuming its draft or creation lock`, async () => {
    const fixture = await installSendApi();
    fixture.resolveThreadOwnership.mockResolvedValue({
      threadId: recentId,
      status: "absent",
      reusePolicy: "canonical-identity-unclaimed",
      serverEpoch: "test-server",
      canonicalRevision: 10,
    });
    const selectIsolation = vi
      .fn()
      .mockRejectedValueOnce(new Error("disconnected"))
      .mockResolvedValueOnce({ available: true, selected: true, provider: "codex" })
      .mockResolvedValueOnce({ available: true, selected: true, provider });
    Object.assign(fixture.api.orchestration, { workspaceAccess: { selectIsolation } });
    rememberIsolation(recentId, true, provider);
    const control = createSendControl();
    const model = provider === "copilot" ? "gpt-5.4" : "claude-sonnet-4-6";
    await render(
      <SendHarness
        threadId={recentId}
        control={control}
        overrides={{
          runtimeMode: "approval-required",
          isLocalDraftThread: true,
          isServerThread: false,
          selectedProvider: provider,
          selectedModel: model,
          selectedModelSelection:
            provider === "copilot"
              ? { provider: "copilot", model }
              : { provider: "claudeAgent", model },
        }}
      />,
    );
    for (let n = 1; n <= 2; n++) {
      await control.onSend();
      expect(selectIsolation).toHaveBeenCalledTimes(n);
      expect(selectIsolation).toHaveBeenLastCalledWith({
        threadId: recentId,
        provider,
        selected: true,
      });
      expect(fixture.dispatchCommand).not.toHaveBeenCalled();
      expect(control.ui.optimistic).not.toHaveBeenCalled();
      expect(pendingThreadCreations.has(recentId)).toBe(false);
      expect(useComposerDraftStore.getState().draftsByThreadId[recentId]?.prompt).toBe(
        "Original follow-up",
      );
    }
    await control.onSend();
    expect(selectIsolation).toHaveBeenCalledTimes(3);
    expect(fixture.dispatchCommand).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        type: "thread.turn.start",
        threadId: recentId,
        modelSelection: expect.objectContaining({ provider }),
      }),
    );
  });
}

it("does not send an isolated draft through another provider or a shell", async () => {
  const fixture = await installSendApi();
  rememberIsolation(recentId, true, "claudeAgent");
  for (const isComposerShellMode of [false, true]) {
    const control = createSendControl();
    if (isComposerShellMode) rememberIsolation(recentId, true, "codex");
    const view = await render(
      <SendHarness
        threadId={recentId}
        control={control}
        overrides={{ runtimeMode: "approval-required", isComposerShellMode }}
      />,
    );
    await control.onSend();
    expect(fixture.dispatchCommand).not.toHaveBeenCalled();
    expect(control.ui.optimistic).not.toHaveBeenCalled();
    await view.unmount();
  }
});
