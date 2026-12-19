import "../../../index.css";

import { createRef, StrictMode, useRef, useState } from "react";
import type { VoiceEvent, VoiceState } from "@bigbud/contracts/voice";
import { VOICE_WARMING_LABEL } from "@bigbud/shared/voiceLevel";
import { userEvent } from "vitest/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { useVoiceStore } from "../../../stores/voice/voice.store";
import { ComposerMicButton, type ComposerMicButtonHandle } from "./ComposerMicButton";
import type { ComposerVoiceStatus } from "./ComposerListeningBar";
import { ComposerVoiceFrame } from "./ComposerVoiceFrame";
import { ComposerPromptEditor, type ComposerPromptEditorHandle } from "./ComposerPromptEditor";
import { useComposerVoiceTarget } from "./useComposerVoiceTarget";

const command = vi.fn(async (_command: unknown) => undefined);
const voiceListeners = new Set<(event: VoiceEvent) => void>();
const readyVoiceState = {
  preferences: { enabled: true, paused: false, model: "model-en" },
  models: [
    { id: "model-en", installed: true },
    { id: "speech-detector", installed: true },
  ],
  microphone: "granted",
} as VoiceState;

function emitVoiceEvent(event: VoiceEvent) {
  for (const listener of voiceListeners) listener(event);
}

function VoiceComposerHarness() {
  const editorRef = useRef<ComposerPromptEditorHandle>(null);
  const micRef = useRef<ComposerMicButtonHandle>(null);
  const target = useComposerVoiceTarget(editorRef, "voice-focus-test");
  const [status, setStatus] = useState<ComposerVoiceStatus | null>(null);
  const [preview, setPreview] = useState<{ stable: string; tentative: string } | null>(null);

  return (
    <ComposerVoiceFrame
      className="w-full"
      threadId="voice-focus-test"
      recording={status}
      preview={preview}
      onFocusChange={target.onFocusChange}
      onStop={() => micRef.current?.stopRecording()}
      onCancel={() => micRef.current?.cancelRecording()}
    >
      <ComposerPromptEditor
        ref={editorRef}
        value="draft"
        cursor={5}
        terminalContexts={[]}
        disabled={false}
        placeholder="Write a message"
        onRemoveTerminalContext={vi.fn()}
        onChange={vi.fn()}
        onPaste={vi.fn()}
        onFocusChange={target.onFocusChange}
      />
      <ComposerMicButton
        ref={micRef}
        owner={target.owner}
        focusedRef={target.focusedRef}
        readSnapshot={target.readSnapshot}
        onInsertFinal={target.insertAtSnapshot}
        onInsertHere={target.insertAtCurrentSelection}
        onPreviewChange={setPreview}
        onStatusChange={setStatus}
      />
    </ComposerVoiceFrame>
  );
}

describe("ComposerPromptEditor dictation transaction", () => {
  beforeEach(() => {
    command.mockClear();
    voiceListeners.clear();
    window.desktopBridge = {
      voice: {
        getState: vi.fn(async () => readyVoiceState),
        subscribe: vi.fn((listener) => {
          voiceListeners.add(listener);
          return () => voiceListeners.delete(listener);
        }),
        command,
      },
    } as never;
    useVoiceStore.setState({ available: true, state: readyVoiceState, error: null });
  });

  afterEach(() => {
    delete window.desktopBridge;
    useVoiceStore.setState({ available: false, state: null, error: null });
  });
  it("inserts one final transcript at the captured cursor without replacing surrounding text", async () => {
    const editorRef = createRef<ComposerPromptEditorHandle>();
    const screen = await render(
      <ComposerPromptEditor
        ref={editorRef}
        value="before after"
        cursor={6}
        terminalContexts={[]}
        disabled={false}
        placeholder="Write a message"
        onRemoveTerminalContext={vi.fn()}
        onChange={vi.fn()}
        onPaste={vi.fn()}
      />,
    );
    const editor = screen.getByTestId("composer-editor");
    const snapshot = editorRef.current!.readDictationSnapshot();

    expect(editorRef.current!.insertDictationAtSnapshot(" spoken", snapshot)).toBe(true);
    await expect.element(editor).toMatchTextContent("before spoken after");
    await editor.click();
    await userEvent.keyboard(
      /mac/i.test(navigator.platform) ? "{Meta>}z{/Meta}" : "{Control>}z{/Control}",
    );
    await expect.element(editor, { timeout: 2500 }).toMatchTextContent("before after");
  });

  it("rejects a stale snapshot after the draft changes", async () => {
    const editorRef = createRef<ComposerPromptEditorHandle>();
    const screen = await render(
      <ComposerPromptEditor
        ref={editorRef}
        value="original"
        cursor={8}
        terminalContexts={[]}
        disabled={false}
        placeholder="Write a message"
        onRemoveTerminalContext={vi.fn()}
        onChange={vi.fn()}
        onPaste={vi.fn()}
      />,
    );
    const editor = screen.getByTestId("composer-editor");
    const snapshot = editorRef.current!.readDictationSnapshot();
    await editor.fill("edited draft");

    expect(editorRef.current!.insertDictationAtSnapshot("late words", snapshot)).toBe(false);
    await expect.element(editor).toMatchTextContent("edited draft");
  });

  it("shows microphone levels while the recognizer is still warming up", async () => {
    const screen = await render(<VoiceComposerHarness />);
    await screen.getByRole("button", { name: "Set up or start bigbud voice" }).click();
    const start = command.mock.calls.find(
      ([cmd]) => (cmd as { type: string }).type === "start",
    )?.[0] as { id: string };
    const state = {
      ...readyVoiceState,
      status: "starting" as const,
      sessionId: start.id,
      warmingUp: true,
    };
    useVoiceStore.setState({ state });
    emitVoiceEvent({ type: "state", state });
    await expect.element(screen.getByText(VOICE_WARMING_LABEL)).toBeVisible();
    expect(document.querySelector(".composer-voice-wave")?.classList).toContain("text-warning");
    const lastBar = document.querySelector<HTMLElement>(".composer-voice-wave > span:last-child");
    await vi.waitFor(() => {
      emitVoiceEvent({ type: "level", id: start.id, level: 0.5 });
      expect(lastBar?.style.transform).toBe("scaleY(1)");
    });
    await screen.getByRole("button", { name: "Cancel dictation" }).click();
  });

  it("shows only the active session’s microphone level and restores the draft on cancel", async () => {
    const screen = await render(<VoiceComposerHarness />);
    const editor = screen.getByTestId("composer-editor").element();
    await screen.getByRole("button", { name: "Set up or start bigbud voice" }).click();
    const start = command.mock.calls.find(
      ([cmd]) => (cmd as { type: string }).type === "start",
    )?.[0] as { id: string };
    const live = { ...readyVoiceState, status: "listening" as const, sessionId: start.id };
    useVoiceStore.setState({ state: live });
    emitVoiceEvent({ type: "state", state: live });
    const lastBar = () =>
      editor.ownerDocument.querySelector<HTMLElement>(
        '[data-composer-voice-pill="listening"] [data-status="listening"] > span:last-child',
      );
    await vi.waitFor(() => expect(lastBar()).not.toBeNull());
    expect(editor.getClientRects().length).toBe(0);
    emitVoiceEvent({ type: "level", id: "other", level: 1 });
    expect(lastBar()!.style.transform).toBe("");
    emitVoiceEvent({ type: "level", id: start.id, level: 0.5 });
    expect(lastBar()!.style.transform).toBe("scaleY(1)");
    await screen.getByRole("button", { name: "Cancel dictation" }).click();
    expect(command).toHaveBeenCalledWith({ type: "cancel", id: start.id });
    await expect.element(screen.getByTestId("composer-editor")).toBeVisible();
    expect(screen.getByTestId("composer-editor").element()).toBe(editor);
    expect(editor.textContent).toContain("draft");
  });

  it("keeps the captured target through StrictMode pill ref replay", async () => {
    const screen = await render(
      <StrictMode>
        <VoiceComposerHarness />
      </StrictMode>,
    );
    const editor = screen.getByTestId("composer-editor");
    await editor.click();
    await screen.getByRole("button", { name: "Set up or start bigbud voice" }).click();
    const start = command.mock.calls.find(
      ([entry]) => (entry as { type: string }).type === "start",
    )?.[0] as { id: string };
    emitVoiceEvent({ type: "partial", id: start.id, stable: " spoken", tentative: "" });
    await screen.getByRole("button", { name: "Stop dictation and insert text" }).click();
    emitVoiceEvent({ type: "final", id: start.id, text: " spoken" });
    await expect.element(editor).toMatchTextContent("draft spoken");
    await expect.element(editor).toBeVisible();
    await expect.element(editor).toHaveFocus();
    await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps the target valid when Stop takes focus from the editor", async () => {
    const screen = await render(<VoiceComposerHarness />);
    const editor = screen.getByTestId("composer-editor");
    await editor.click();
    await screen.getByRole("button", { name: "Set up or start bigbud voice" }).click();
    const start = command.mock.calls.find(
      ([entry]) => (entry as { type: string }).type === "start",
    )?.[0] as { id: string };
    emitVoiceEvent({ type: "partial", id: start.id, stable: "", tentative: "" });
    await screen.getByRole("button", { name: "Stop dictation and insert text" }).click();
    expect(command).toHaveBeenCalledWith({ type: "stop", id: start.id });

    emitVoiceEvent({ type: "final", id: start.id, text: "spoken" });
    await expect.element(editor).toMatchTextContent("draftspoken");
    await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
  });

  it("hands keyboard focus back through finalization and restores the editor after Stop", async () => {
    const screen = await render(<VoiceComposerHarness />);
    const editor = screen.getByTestId("composer-editor");
    await editor.click();
    await screen.getByRole("button", { name: "Set up or start bigbud voice" }).click();
    const start = command.mock.calls.find(
      ([entry]) => (entry as { type: string }).type === "start",
    )?.[0] as { id: string };
    emitVoiceEvent({ type: "partial", id: start.id, stable: "", tentative: "" });
    await vi.waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Stop dictation and insert text" }).element(),
      ).toBeVisible(),
    );
    const stop = screen.getByRole("button", { name: "Stop dictation and insert text" });
    stop.element().focus();
    expect(document.activeElement).toBe(stop.element());

    await userEvent.keyboard("{Enter}");
    expect(command).toHaveBeenCalledWith({ type: "stop", id: start.id });
    await vi.waitFor(() =>
      expect(document.activeElement).toBe(
        document.querySelector('[data-composer-voice-pill="listening"] > div'),
      ),
    );
    emitVoiceEvent({ type: "final", id: start.id, text: "spoken" });

    await expect.element(editor).toMatchTextContent("draftspoken");
    await vi.waitFor(() => expect(document.activeElement).toBe(editor.element()));
    await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
  });

  it("hands focus off when an external state change finalizes dictation", async () => {
    const screen = await render(<VoiceComposerHarness />);
    const editor = screen.getByTestId("composer-editor");
    await editor.click();
    await screen.getByRole("button", { name: "Set up or start bigbud voice" }).click();
    const start = command.mock.calls.find(
      ([entry]) => (entry as { type: string }).type === "start",
    )?.[0] as { id: string };
    emitVoiceEvent({ type: "partial", id: start.id, stable: "", tentative: "" });
    await vi.waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Stop dictation and insert text" }).element(),
      ).toBeVisible(),
    );
    const stop = screen.getByRole("button", { name: "Stop dictation and insert text" });
    stop.element().focus();
    expect(document.activeElement).toBe(stop.element());
    const pillContent = stop.element().closest("[data-composer-voice-pill]")?.firstElementChild;

    emitVoiceEvent({
      type: "state",
      state: { ...readyVoiceState, status: "finalizing", sessionId: start.id },
    });
    await vi.waitFor(() =>
      expect(document.activeElement).toBe(
        document.querySelector('[data-composer-voice-pill="listening"] > div'),
      ),
    );
    expect(document.querySelector('[data-composer-voice-pill="listening"] > div')).toBe(
      pillContent,
    );
    emitVoiceEvent({ type: "final", id: start.id, text: "spoken" });

    await expect.element(editor).toMatchTextContent("draftspoken");
    await vi.waitFor(() => expect(document.activeElement).toBe(editor.element()));
    await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps the target valid when Use original takes focus from the editor", async () => {
    const screen = await render(<VoiceComposerHarness />);
    const editor = screen.getByTestId("composer-editor");
    await editor.click();
    await screen.getByRole("button", { name: "Set up or start bigbud voice" }).click();
    const start = command.mock.calls.find(
      ([entry]) => (entry as { type: string }).type === "start",
    )?.[0] as { id: string };
    useVoiceStore.setState({
      state: { ...readyVoiceState, cleaning: true, sessionId: start.id },
    });
    await screen.getByRole("button", { name: "Use original" }).click();
    expect(command).toHaveBeenCalledWith({ type: "use-original", id: start.id });

    emitVoiceEvent({ type: "final", id: start.id, text: "original" });
    await expect.element(editor).toMatchTextContent("draftoriginal");
  });

  it("inserts into the clicked composer when its editor was initially unfocused", async () => {
    const screen = await render(<VoiceComposerHarness />);
    const editor = screen.getByTestId("composer-editor");
    expect(document.activeElement).not.toBe(editor.element());
    await screen.getByRole("button", { name: "Set up or start bigbud voice" }).click();
    const start = command.mock.calls.find(
      ([entry]) => (entry as { type: string }).type === "start",
    )?.[0] as { id: string };

    emitVoiceEvent({ type: "final", id: start.id, text: "spoken" });
    await expect.element(editor).toMatchTextContent("draftspoken");
  });

  it("does not steal focus from another control during external finalization", async () => {
    const screen = await render(<VoiceComposerHarness />);
    const editor = screen.getByTestId("composer-editor");
    const elsewhere = document.createElement("button");
    elsewhere.textContent = "Elsewhere";
    document.body.append(elsewhere);
    try {
      await screen.getByRole("button", { name: "Set up or start bigbud voice" }).click();
      const start = command.mock.calls.find(
        ([entry]) => (entry as { type: string }).type === "start",
      )?.[0] as { id: string };
      emitVoiceEvent({ type: "partial", id: start.id, stable: "", tentative: "" });
      elsewhere.focus();
      emitVoiceEvent({
        type: "state",
        state: { ...readyVoiceState, status: "finalizing", sessionId: start.id },
      });
      expect(document.activeElement).toBe(elsewhere);

      emitVoiceEvent({ type: "final", id: start.id, text: "spoken" });
      await expect.element(editor).toMatchTextContent("draft");
      await expect.element(screen.getByRole("alert")).toMatchTextContent("spoken");
      expect(document.activeElement).toBe(elsewhere);
    } finally {
      elsewhere.remove();
    }
  });

  it("hides previews and prevents insertion after whole-window blur", async () => {
    const screen = await render(<VoiceComposerHarness />);
    const editor = screen.getByTestId("composer-editor");
    await editor.click();
    await screen.getByRole("button", { name: "Set up or start bigbud voice" }).click();
    const start = command.mock.calls.find(
      ([entry]) => (entry as { type: string }).type === "start",
    )?.[0] as { id: string };
    emitVoiceEvent({ type: "partial", id: start.id, stable: "live", tentative: " preview" });
    await expect.element(screen.getByLabelText("Live transcription preview")).toBeInTheDocument();

    window.dispatchEvent(new Event("blur"));
    await expect
      .element(screen.getByLabelText("Live transcription preview"))
      .not.toBeInTheDocument();
    emitVoiceEvent({ type: "partial", id: start.id, stable: "stale", tentative: " preview" });
    emitVoiceEvent({ type: "final", id: start.id, text: "spoken" });
    await expect.element(screen.getByRole("alert")).toMatchTextContent("spoken");
    await expect.element(editor).toMatchTextContent("draft");
  });
});
