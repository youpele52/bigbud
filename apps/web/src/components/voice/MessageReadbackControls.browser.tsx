import "../../index.css";

import type { ThreadId } from "@bigbud/contracts";
import type { VoiceState } from "@bigbud/contracts/voice";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { useStore } from "../../stores/main";
import { useVoiceStore } from "../../stores/voice/voice.store";
import { TimelineThreadIdContext } from "../chat/messages/MessagesTimeline.truncatedMessage";
import { usePlaybackFeedback } from "./voiceReadback.playback";
import { MessageReadbackControls } from "./MessageReadbackControls";

// Vitest itself hosts this component in an iframe. Exercise ownership separately in unit tests.
vi.mock(import("./voiceReadback.source"), async (original) => ({
  ...(await original()),
  foregroundOwner: () => true,
}));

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
          messages: [
            {
              id: "reply-two",
              turnId: "turn-two",
              role: "assistant",
              text: "Second reply",
              streaming: false,
            },
          ],
        } as never,
      ],
    });
  });

  afterEach(() => {
    usePlaybackFeedback.setState({ value: null });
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

  it("offers replay for truncated replies and Stop while the first page loads", async () => {
    usePlaybackFeedback.setState({
      value: { threadId, turnId: "turn-large", pendingJob: "loading" },
    });
    const view = await renderControls(
      <MessageReadbackControls
        message={{ id: "large", turnId: "turn-large", text: "preview", textTruncated: true }}
      />,
    );
    try {
      await expect
        .element(view.getByRole("button", { name: "Replay assistant message" }))
        .toBeVisible();
      await view.getByRole("button", { name: "Stop assistant playback" }).click();
      expect(command).toHaveBeenCalledWith({ type: "readback-stop", job: "loading" });
    } finally {
      await view.unmount();
    }
  });

  it("reads a failed summary only on explicit request for its message", async () => {
    const state = voiceState({ mode: "summary" });
    useVoiceStore.getState().setState({
      ...state,
      readback: {
        ...state.readback!,
        threadId,
        turnId: "turn-two",
        replayMessageId: "reply-two",
        summaryRecovery: true,
        error: "Summary unavailable.",
      },
    });
    const view = await renderControls(
      <>
        {controls({ id: "reply-one", turnId: "turn-two", text: "Other" })}
        {controls({ id: "reply-two", turnId: "turn-two", text: "Second reply" })}
      </>,
    );
    try {
      expect(command).not.toHaveBeenCalled();
      await view.getByRole("button", { name: "Read full response" }).click();
      expect(command).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "readback",
          replay: true,
          final: true,
          messageId: "reply-two",
          text: "Second reply",
        }),
      );
      expect(useVoiceStore.getState().state?.readback?.mode).toBe("summary");
    } finally {
      await view.unmount();
    }
  });

  it("offers recovery on an empty final message but only Stop while paging", async () => {
    const state = voiceState({ mode: "summary" });
    const turnId = "turn-large";
    const replayMessageId = "last";
    useVoiceStore.getState().setState({
      ...state,
      readback: {
        ...state.readback!,
        threadId,
        turnId,
        replayMessageId,
        summaryRecovery: true,
        error: null,
      },
    });
    const view = await renderControls(controls({ id: replayMessageId, turnId, text: "" }));
    try {
      const retry = view.getByRole("button", { name: "Read full response" });
      await expect.element(retry).toBeVisible();
      usePlaybackFeedback.setState({
        value: { threadId, turnId, replayMessageId, pendingJob: "loading" },
      });
      await expect.element(retry).not.toBeInTheDocument();
      await expect
        .element(view.getByRole("button", { name: "Stop assistant playback" }))
        .toBeVisible();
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

  it("keeps pending and active replay controls on one message within a turn", async () => {
    const turnId = "turn-visible";
    usePlaybackFeedback.setState({
      value: { threadId, turnId, replayMessageId: "first", pendingJob: "loading" },
    });
    const view = await renderControls(
      <>
        {controls({ id: "first", turnId, text: "First" })}
        {controls({ id: "second", turnId, text: "Second" })}
      </>,
    );
    const stop = (id: string) =>
      view.getByTestId(id).getByRole("button", { name: "Stop assistant playback" });
    await expect.element(stop("first")).toBeVisible();
    expect(stop("second").query()).toBeNull();
    usePlaybackFeedback.setState({ value: null });
    const state = voiceState({ status: "speaking" });
    useVoiceStore
      .getState()
      .setState({ ...state, readback: { ...state.readback!, replayMessageId: "first" } });
    await expect
      .element(view.getByTestId("first").getByRole("button", { name: "Pause assistant playback" }))
      .toBeVisible();
    expect(stop("second").query()).toBeNull();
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
      const group = view
        .getByTestId("matching-reply")
        .getByRole("group", { name: "Assistant playback" });
      expect(group.element().querySelectorAll("button")).toHaveLength(3);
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
