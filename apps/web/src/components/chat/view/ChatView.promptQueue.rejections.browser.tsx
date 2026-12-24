import { ThreadId, TurnId } from "@bigbud/contracts";
import { page } from "vitest/browser";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { __resetNativeApiForTests } from "../../../rpc/nativeApi";
import { ThreadErrorBanner } from "../common/ThreadErrorBanner";
import { usePromptQueue } from "./ChatView.promptQueue.logic";
import { toastManager } from "~/components/ui/toast.manager";

const threadId = ThreadId.make("thread-prompt-queue-errors");
const projectedPrompts = [
  { id: "prompt-1", text: "Projected prompt", createdAt: "2026-08-01T00:00:00.000Z" },
];

function Harness(props: {
  onError: (message: string) => void;
  active?: boolean;
  settings?: boolean;
}) {
  const queue = usePromptQueue({
    threadId,
    projectedPrompts,
    activeTurnInProgress: props.active === true,
    activeTurnId: props.active ? TurnId.make("observed") : null,
    sessionEpoch: 3,
    onError: props.onError,
    newId: () => "prompt-new",
    releaseSettings: props.settings
      ? {
          modelSelection: { provider: "claudeAgent", model: "sonnet" },
          runtimeMode: "full-access",
          interactionMode: "default",
        }
      : undefined,
  });
  return (
    <>
      <output>{queue.queuedPrompts.map((prompt) => prompt.text).join(",")}</output>
      <button onClick={() => queue.queuePrompt("Queued")}>Queue</button>
      <button onClick={() => queue.removeQueuedPrompt("prompt-1")}>Remove</button>
      <button onClick={() => void queue.interruptAndFlushQueuedPrompts()}>Send now</button>
    </>
  );
}

function RenderedErrorHarness() {
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <ThreadErrorBanner error={error} threadId={threadId} />
      <Harness onError={setError} />
    </>
  );
}

describe("usePromptQueue command rejection", () => {
  afterEach(() => {
    delete window.nativeApi;
    __resetNativeApiForTests();
    document.body.innerHTML = "";
  });

  it("reports queue, remove, and flush rejection without mutating projection", async () => {
    const dispatchCommand = vi.fn(async () => {
      throw new Error("Queue command rejected");
    });
    window.nativeApi = { orchestration: { dispatchCommand } } as never;
    __resetNativeApiForTests();
    const onError = vi.fn();
    await render(<Harness onError={onError} />);

    for (const label of ["Queue", "Remove", "Send now"]) {
      await page.getByRole("button", { name: label }).click();
      await vi.waitFor(() => expect(onError).toHaveBeenCalledWith("Queue command rejected"));
      expect(document.querySelector("output")?.textContent).toBe("Projected prompt");
      onError.mockClear();
    }
    expect(dispatchCommand).toHaveBeenCalledTimes(3);
  });

  it("dispatches the routine text follow-up with authoritative auto delivery", async () => {
    const dispatchCommand = vi.fn(async (_command: unknown) => ({ sequence: 1 }));
    window.nativeApi = { orchestration: { dispatchCommand } } as never;
    __resetNativeApiForTests();
    await render(<Harness onError={() => {}} />);

    await page.getByRole("button", { name: "Queue" }).click();
    await vi.waitFor(() => expect(dispatchCommand).toHaveBeenCalledOnce());
    expect(dispatchCommand).toHaveBeenCalledWith(
      expect.objectContaining({ type: "thread.message.submit", delivery: "auto" }),
    );
  });

  it("renders a rejection through the established ChatView error surface", async () => {
    window.nativeApi = {
      orchestration: {
        dispatchCommand: vi.fn(async () => {
          throw new Error("Queue command rejected");
        }),
      },
    } as never;
    __resetNativeApiForTests();
    await render(<RenderedErrorHarness />);

    await page.getByRole("button", { name: "Remove" }).click();
    await vi.waitFor(() => {
      expect(page.getByRole("alert")).toMatchTextContent("Queue command rejected");
    });
    expect(document.querySelector("output")?.textContent).toBe("Projected prompt");
    await page.getByRole("button", { name: "Dismiss error" }).click();
    await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
  });

  it("renders projection after remount and dispatches remove and idle Send now", async () => {
    const dispatchCommand = vi.fn(async (_command: unknown) => ({ sequence: 1 }));
    window.nativeApi = { orchestration: { dispatchCommand } } as never;
    __resetNativeApiForTests();
    const first = await render(<Harness onError={() => {}} />);
    expect(document.querySelector("output")?.textContent).toBe("Projected prompt");
    await first.unmount();

    await render(<Harness onError={() => {}} />);
    expect(document.querySelector("output")?.textContent).toBe("Projected prompt");
    await page.getByRole("button", { name: "Remove" }).click();
    await page.getByRole("button", { name: "Send now" }).click();
    await vi.waitFor(() => expect(dispatchCommand).toHaveBeenCalledTimes(2));
    expect(dispatchCommand.mock.calls[0]?.[0]).toMatchObject({
      type: "thread.queued-prompt.remove",
      messageId: "prompt-1",
    });
    expect(dispatchCommand.mock.calls[1]?.[0]).toMatchObject({
      type: "thread.queued-prompt.flush",
      messageIds: ["prompt-1"],
      userRelease: true,
    });
  });

  it("interrupts an active turn and leaves settlement to the server", async () => {
    const dispatchCommand = vi.fn(async (_command: unknown) => ({ sequence: 1 }));
    window.nativeApi = { orchestration: { dispatchCommand } } as never;
    __resetNativeApiForTests();
    await render(<Harness active onError={() => {}} />);
    await page.getByRole("button", { name: "Send now" }).click();
    await vi.waitFor(() => expect(dispatchCommand).toHaveBeenCalledOnce());
    expect(dispatchCommand).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "thread.queued-prompt.flush",
        expectedTurnId: "observed",
        expectedSessionEpoch: 3,
      }),
    );
    expect(document.querySelector("output")?.textContent).toBe("Projected prompt");
  });

  it("captures the composer's model atomically with Send now", async () => {
    const dispatchCommand = vi.fn(async (_command: unknown) => ({ sequence: 1 }));
    window.nativeApi = { orchestration: { dispatchCommand } } as never;
    __resetNativeApiForTests();
    await render(<Harness onError={() => {}} settings />);
    await page.getByRole("button", { name: "Send now" }).click();
    await vi.waitFor(() => expect(dispatchCommand).toHaveBeenCalledOnce());
    expect(dispatchCommand).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "thread.queued-prompt.flush",
        releaseSettings: expect.objectContaining({
          modelSelection: { provider: "claudeAgent", model: "sonnet" },
        }),
      }),
    );
  });
  it("shows a factual info status for a known refusal while retaining the projected queue", async () => {
    const toast = vi.spyOn(toastManager, "add").mockReturnValue("queue-status");
    const onError = vi.fn();
    window.nativeApi = {
      orchestration: {
        dispatchCommand: vi.fn(async () => {
          throw Object.assign(new Error("Your prompts remain queued."), {
            code: "queue_pending_start",
          });
        }),
      },
    } as never;
    __resetNativeApiForTests();
    await render(<Harness onError={onError} />);
    await page.getByRole("button", { name: "Send now" }).click();
    await vi.waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({ type: "info", description: "Your prompts remain queued." }),
      ),
    );
    expect(onError).not.toHaveBeenCalled();
    expect(document.querySelector("output")?.textContent).toBe("Projected prompt");
    toast.mockRestore();
  });

  it("names the provider when its update holds the queue", async () => {
    const toast = vi.spyOn(toastManager, "add").mockReturnValue("queue-status");
    const onError = vi.fn();
    window.nativeApi = {
      orchestration: {
        dispatchCommand: vi.fn(async () => {
          throw Object.assign(new Error("Refused"), { code: "queue_tool_updating" });
        }),
      },
    } as never;
    __resetNativeApiForTests();
    await render(<Harness onError={onError} settings />);
    await page.getByRole("button", { name: "Send now" }).click();
    await vi.waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "info",
          description: "Claude is updating. Your message will send when it finishes.",
        }),
      ),
    );
    expect(onError).not.toHaveBeenCalled();
    toast.mockRestore();
  });
});
