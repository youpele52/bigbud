import "../../../index.css";

import { createRef, useRef, useState } from "react";
import type { VoiceEvent, VoiceState } from "@bigbud/contracts/voice";
import { userEvent } from "vitest/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { useVoiceStore } from "../../../stores/voice/voice.store";
import { ComposerMicButton, type ComposerMicButtonHandle } from "./ComposerMicButton";
import { ComposerListeningBar, type ComposerVoiceStatus } from "./ComposerListeningBar";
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
  const [recording, setRecording] = useState(false);
  const [status, setStatus] = useState<ComposerVoiceStatus | null>(null);
  const [preview, setPreview] = useState<{ stable: string; tentative: string } | null>(null);

  return (
    <>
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
      {recording ? (
        <ComposerListeningBar
          status={status ?? "starting"}
          preview={preview}
          onStop={() => micRef.current?.stopRecording()}
          onCancel={() => micRef.current?.cancelRecording()}
        />
      ) : null}
      <ComposerMicButton
        ref={micRef}
        owner={target.owner}
        focusedRef={target.focusedRef}
        readSnapshot={target.readSnapshot}
        onInsertFinal={target.insertAtSnapshot}
        onInsertHere={target.insertAtCurrentSelection}
        onPreviewChange={setPreview}
        onRecordingChange={setRecording}
        onStatusChange={setStatus}
      />
    </>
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
    await expect.element(editor).toHaveTextContent("before spoken after");
    await editor.click();
    await userEvent.keyboard(
      /mac/i.test(navigator.platform) ? "{Meta>}z{/Meta}" : "{Control>}z{/Control}",
    );
    await expect.element(editor, { timeout: 2500 }).toHaveTextContent("before after");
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
    await expect.element(editor).toHaveTextContent("edited draft");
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
    await expect.element(editor).toHaveTextContent("draftspoken");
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
    await expect.element(editor).toHaveTextContent("draftoriginal");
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
    await expect.element(editor).toHaveTextContent("draftspoken");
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
    await expect.element(screen.getByRole("alert")).toHaveTextContent("spoken");
    await expect.element(editor).toHaveTextContent("draft");
  });
});
