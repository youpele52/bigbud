import "../../index.css";

import type { ThreadId } from "@bigbud/contracts";
import type { VoiceState } from "@bigbud/contracts/voice";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { useStore } from "../../stores/main";
import { useVoiceStore } from "../../stores/voice/voice.store";
import { TimelineThreadIdContext } from "../chat/messages/MessagesTimeline.truncatedMessage";
import { MessageReadbackControls } from "./MessageReadbackControls";

const command = vi.fn(async (_command: unknown) => undefined);
const threadId = "thread-readback" as ThreadId;
const job = "job-live";

function voiceState(
  input: {
    enabled?: boolean;
    mode?: "full" | "summary";
    status?: "idle" | "speaking" | "summarizing" | "paused";
    activeThreadId?: string;
    activeTurnId?: string;
  } = {},
): VoiceState {
  return {
    preferences: {
      enabled: true,
      global: false,
      paused: false,
      shortcut: "Alt+V",
      language: "en",
      model: null,
      device: null,
      previewMain: true,
      previewFloaty: true,
      previewExternal: false,
      waveform: true,
      cleanup: "off",
    },
    readback: {
      enabled: input.enabled ?? true,
      acknowledged: true,
      mode: input.mode ?? "full",
      voice: null,
      rate: 1,
      includeCode: false,
      includePaths: false,
      includeUrls: false,
      voices: [],
      status: input.status ?? "idle",
      ...(input.status && input.status !== "idle"
        ? {
            job,
            threadId: input.activeThreadId ?? threadId,
            turnId: input.activeTurnId ?? "turn-visible",
          }
        : {}),
    },
    models: [],
    recommended: null,
    devices: [],
    microphone: "unavailable",
    shortcutActive: false,
    download: null,
    status: "idle",
    sessionId: null,
    scanning: false,
    error: null,
    externalDelivery: "automatic",
  };
}

function controls(message: { id: string; turnId: string; text: string }) {
  return (
    <span data-testid={message.id}>
      <p>{message.text}</p>
      <MessageReadbackControls message={message} />
    </span>
  );
}

function renderControls(children: React.ReactNode) {
  return render(
    <TimelineThreadIdContext.Provider value={threadId}>
      {children}
    </TimelineThreadIdContext.Provider>,
  );
}

describe("MessageReadbackControls", () => {
  beforeEach(() => {
    command.mockClear();
    window.desktopBridge = { voice: { command } } as never;
    useVoiceStore.getState().setState(voiceState());
    useStore.setState({
      threads: [
        {
          id: threadId,
          session: { sessionEpoch: 7 },
        } as never,
      ],
    });
  });

  afterEach(() => {
    delete window.desktopBridge;
    useVoiceStore.setState({ state: null });
    useStore.setState({ threads: [] });
  });

  it("replays only the clicked visible assistant reply in Full mode", async () => {
    const view = await renderControls(
      <>
        {controls({ id: "reply-one", turnId: "turn-one", text: "First reply" })}
        {controls({ id: "reply-two", turnId: "turn-two", text: "Second reply" })}
      </>,
    );
    try {
      await expect.element(view.getByText("Second reply")).toBeVisible();
      await view
        .getByTestId("reply-two")
        .getByRole("button", { name: "Replay assistant message" })
        .click();
      expect(command).toHaveBeenCalledTimes(1);
      expect(command).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "readback",
          threadId,
          turnId: "turn-two",
          sessionEpoch: 7,
          text: "Second reply",
          final: true,
          replay: true,
        }),
      );
    } finally {
      await view.unmount();
    }
  });

  it("does not offer replay in Summary mode", async () => {
    useVoiceStore.getState().setState(voiceState({ mode: "summary" }));
    const view = await renderControls(controls({ id: "reply", turnId: "turn-one", text: "Reply" }));
    try {
      await expect
        .element(view.getByRole("button", { name: "Replay assistant message" }))
        .not.toBeInTheDocument();
      expect(command).not.toHaveBeenCalled();
    } finally {
      await view.unmount();
    }
  });

  it("routes pause and stop only to the matching live job", async () => {
    useVoiceStore.getState().setState(voiceState({ status: "speaking" }));
    const view = await renderControls(
      <>
        {controls({ id: "matching-reply", turnId: "turn-visible", text: "Live reply" })}
        {controls({ id: "other-reply", turnId: "turn-other", text: "Other reply" })}
      </>,
    );
    try {
      await expect
        .element(
          view.getByTestId("other-reply").getByRole("button", { name: "Pause assistant playback" }),
        )
        .not.toBeInTheDocument();
      await view
        .getByTestId("matching-reply")
        .getByRole("button", { name: "Pause assistant playback" })
        .click();
      await view
        .getByTestId("matching-reply")
        .getByRole("button", { name: "Stop assistant playback" })
        .click();
      expect(command).toHaveBeenCalledTimes(2);
      expect(command).toHaveBeenNthCalledWith(1, { type: "readback-pause", job });
      expect(command).toHaveBeenNthCalledWith(2, { type: "readback-stop", job });
    } finally {
      await view.unmount();
    }
  });

  it("offers no replay, pause, or stop actions when TTS is disabled", async () => {
    useVoiceStore.getState().setState(voiceState({ enabled: false, status: "speaking" }));
    const view = await renderControls(
      controls({ id: "reply", turnId: "turn-visible", text: "Reply" }),
    );
    try {
      await expect.element(view.getByRole("button")).not.toBeInTheDocument();
      expect(command).not.toHaveBeenCalled();
    } finally {
      await view.unmount();
    }
  });
});
