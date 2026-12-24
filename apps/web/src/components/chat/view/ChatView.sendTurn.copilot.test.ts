import { describe, expect, it, vi } from "vitest";
import { sendChatTurn } from "./ChatView.sendTurn.actions.chat";
import type * as Guard from "../provider/copilotRuntime.guard";
const mocks = vi.hoisted(() => ({
  guard: vi.fn<typeof Guard.ensureCopilotRuntimeForChat>(async () => false),
  prepare: vi.fn(),
  toast: vi.fn(),
}));
vi.mock("../provider/copilotRuntime.guard", () => ({ ensureCopilotRuntimeForChat: mocks.guard }));
vi.mock("../../ui/toast", () => ({ toastManager: { add: mocks.toast } }));
vi.mock("./ChatView.sendTurn.prepare", () => ({
  prepareComposerPrompt: mocks.prepare,
  notifyOmittedTerminalContexts: vi.fn(),
}));

describe("missing Copilot send guard", () => {
  it("returns before preparing/resetting the composer, creating a thread, or dispatching a turn", async () => {
    const resetComposerDraft = vi.fn();
    const onSend = vi.fn();
    const dispatchCommand = vi.fn();
    await sendChatTurn({
      api: { orchestration: { dispatchCommand } } as never,
      input: {
        activeThread: { id: "draft" },
        selectedModelSelection: { provider: "copilot", model: "auto" },
      } as never,
      onSend,
      resetComposerDraft,
      ensureRemoteExecutionTargetAccess: vi.fn(),
    });
    expect(mocks.guard).toHaveBeenCalled();
    expect(mocks.prepare).not.toHaveBeenCalled();
    expect(resetComposerDraft).not.toHaveBeenCalled();
    expect(onSend).not.toHaveBeenCalled();
    expect(dispatchCommand).not.toHaveBeenCalled();
  });

  it("blocks an incompatible runtime with the settings warning before any composer or turn mutation", async () => {
    const actual = await vi.importActual<typeof Guard>("../provider/copilotRuntime.guard");
    mocks.guard.mockImplementationOnce(actual.ensureCopilotRuntimeForChat);
    mocks.prepare.mockClear();
    mocks.toast.mockClear();
    const resetComposerDraft = vi.fn();
    const onSend = vi.fn();
    const dispatchCommand = vi.fn();
    const copilotRuntime = vi.fn(async () => ({ available: true, compatibility: "incompatible" }));
    const openCopilotSettings = vi.fn();
    await sendChatTurn({
      api: { orchestration: { dispatchCommand }, server: { copilotRuntime } } as never,
      input: {
        activeThread: { id: "draft" },
        selectedModelSelection: { provider: "copilot", model: "auto" },
        openCopilotSettings,
      } as never,
      onSend,
      resetComposerDraft,
      ensureRemoteExecutionTargetAccess: vi.fn(),
    });
    expect(mocks.guard).toHaveBeenLastCalledWith(expect.anything(), openCopilotSettings);
    expect(copilotRuntime).toHaveBeenCalledWith({ action: "status" });
    expect(mocks.toast).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ type: "warning", id: "copilot-runtime-incompatible" }),
    );
    mocks.toast.mock.calls[0]![0].actionProps.onClick();
    expect(openCopilotSettings).toHaveBeenCalledTimes(1);
    expect(mocks.prepare).not.toHaveBeenCalled();
    expect(resetComposerDraft).not.toHaveBeenCalled();
    expect(onSend).not.toHaveBeenCalled();
    expect(dispatchCommand).not.toHaveBeenCalled();
  });
});
