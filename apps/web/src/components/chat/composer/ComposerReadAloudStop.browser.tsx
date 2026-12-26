import "../../../index.css";
import type { ReadbackState, VoiceState } from "@bigbud/contracts/voice";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import { useVoiceStore } from "~/stores/voice/voice.store";
import { usePlaybackFeedback } from "../../voice/voiceReadback.playback";
import { SpeakingRatePopover } from "../../voice/SpeakingRate";
import { ComposerPrimaryActions } from "./ComposerPrimaryActions";
import { ESCAPE_STOP_HOLD_MS } from "./ComposerEscapeStop.logic";
import { ComposerReadAloudStop } from "./ComposerReadAloudStop";

const command = vi.fn(async (_command: unknown) => undefined);
const onInterrupt = vi.fn();
const stopReading = { type: "readback-stop", job: "reply" };
const settle = (ms = 60) => new Promise((resolve) => setTimeout(resolve, ms));

/** Sent from inside the page: driver round trips can outlast the hold time on a busy machine. */
function key(type: "keydown" | "keyup", name = "Escape") {
  document.body.dispatchEvent(new KeyboardEvent(type, { key: name, bubbles: true }));
}

function playback(status: ReadbackState["status"], threadId = "thread") {
  useVoiceStore.setState({
    state: { readback: { status, threadId, job: "reply" } } as VoiceState,
  });
}

beforeEach(() => {
  command.mockClear();
  onInterrupt.mockClear();
  window.desktopBridge = { voice: { command } } as never;
});

afterEach(() => {
  useVoiceStore.setState({ state: null });
  usePlaybackFeedback.setState({ value: null });
  delete window.desktopBridge;
});

const renderChat = () =>
  render(
    <div data-chat-focus-scope="true" data-default-chat-focus-scope="true" className="pt-20">
      <ComposerReadAloudStop>
        <input aria-label="Composer" />
        <SpeakingRatePopover job="reply" rate={1} />
        <ComposerPrimaryActions
          compact={false}
          pendingAction={null}
          isRunning
          showPlanFollowUpPrompt={false}
          promptHasText={false}
          isSendBusy={false}
          isConnecting={false}
          isPreparingWorktree={false}
          hasSendableContent={false}
          onPreviousPendingQuestion={() => {}}
          onInterrupt={onInterrupt}
          onImplementPlanInNewThread={() => {}}
        />
      </ComposerReadAloudStop>
    </div>,
  );

it.each(["summarizing", "speaking", "paused"] as const)(
  "stops only the reading on a double Escape while %s, then the thread on the next",
  async (status) => {
    playback(status);
    await renderChat();
    await page.getByRole("textbox", { name: "Composer" }).click();
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByTestId("composer-escape-stop-hint")).toBeVisible();
    await expect
      .element(page.getByTestId("composer-escape-stop-hint"))
      .toHaveTextContent("Press Esc again or hold to stop reading");
    expect(command).not.toHaveBeenCalled();
    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() => expect(command).toHaveBeenCalledExactlyOnceWith(stopReading));
    expect(onInterrupt).not.toHaveBeenCalled();

    playback("idle");
    await settle();
    await userEvent.keyboard("{Escape}{Escape}");
    await vi.waitFor(() => expect(onInterrupt).toHaveBeenCalledOnce());
    expect(command).toHaveBeenCalledOnce();
  },
);

it("stops the reading once when Escape is held, and never the thread", async () => {
  playback("speaking");
  await renderChat();
  key("keydown");
  await settle(ESCAPE_STOP_HOLD_MS / 2);
  expect(command).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(command).toHaveBeenCalledExactlyOnceWith(stopReading));
  playback("idle");
  await settle(ESCAPE_STOP_HOLD_MS + 100);
  key("keyup");
  expect(command).toHaveBeenCalledOnce();
  expect(onInterrupt).not.toHaveBeenCalled();
});

it("does not stop a thread when Escape is held without read aloud", async () => {
  await renderChat();
  await userEvent.keyboard("{Escape>}");
  await settle(ESCAPE_STOP_HOLD_MS + 100);
  await userEvent.keyboard("{/Escape}");
  expect(onInterrupt).not.toHaveBeenCalled();
});

it("keeps reading after a single tap, another key during a hold, or losing focus", async () => {
  playback("speaking");
  await renderChat();
  key("keydown");
  await settle();
  key("keyup");
  await settle(ESCAPE_STOP_HOLD_MS + 100);
  key("keydown");
  await settle();
  key("keydown", "a");
  await settle(ESCAPE_STOP_HOLD_MS + 100);
  key("keyup");
  key("keydown");
  await settle();
  window.dispatchEvent(new FocusEvent("blur"));
  await settle(ESCAPE_STOP_HOLD_MS + 100);
  key("keyup");
  expect(command).not.toHaveBeenCalled();
});

it("stops another open chat's reading before this chat's thread", async () => {
  playback("speaking", "another-thread");
  await renderChat();
  await userEvent.keyboard("{Escape}{Escape}");
  await vi.waitFor(() => expect(command).toHaveBeenCalledExactlyOnceWith(stopReading));
  expect(onInterrupt).not.toHaveBeenCalled();
});

it("cancels a reply that is still loading before it is spoken", async () => {
  usePlaybackFeedback.setState({ value: { pendingJob: "reply" } as never });
  await renderChat();
  await userEvent.keyboard("{Escape}{Escape}");
  await vi.waitFor(() => expect(command).toHaveBeenCalledExactlyOnceWith(stopReading));
  expect(onInterrupt).not.toHaveBeenCalled();
});

it("never reaches the thread while the desktop app has not confirmed the stop", async () => {
  playback("speaking");
  await renderChat();
  await userEvent.keyboard("{Escape}{Escape}{Escape}{Escape}");
  await settle();
  expect(command).toHaveBeenCalledWith(stopReading);
  expect(onInterrupt).not.toHaveBeenCalled();
});

it("works where a chat has no composer", async () => {
  playback("speaking");
  await render(
    <div data-chat-focus-scope="true" data-default-chat-focus-scope="true">
      <ComposerReadAloudStop />
    </div>,
  );
  await userEvent.keyboard("{Escape}{Escape}");
  await vi.waitFor(() => expect(command).toHaveBeenCalledExactlyOnceWith(stopReading));
});

it("closes the speed popup without counting that Escape", async () => {
  playback("speaking");
  await renderChat();
  await page.getByRole("button", { name: "Speaking rate: 1×" }).click();
  const slider = page.getByRole("slider", { name: "Speaking rate" });
  await expect.element(slider).toBeVisible();
  await userEvent.keyboard("{Escape>}");
  await expect.element(slider).not.toBeInTheDocument();
  await settle(ESCAPE_STOP_HOLD_MS + 100);
  await userEvent.keyboard("{/Escape}");
  expect(command).not.toHaveBeenCalled();
});
