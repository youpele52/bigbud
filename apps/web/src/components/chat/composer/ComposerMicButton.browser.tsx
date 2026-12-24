import "../../../index.css";

import type { VoiceEvent, VoiceState } from "@bigbud/contracts/voice";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { useVoiceStore } from "../../../stores/voice/voice.store";
import { ComposerMicButton } from "./ComposerMicButton";
import { ComposerListeningBar } from "./ComposerListeningBar";
import { VoiceCleanupSettings } from "../../voice/VoiceCleanupSettings";
import { VoiceModelCatalog } from "../../voice/VoiceModelCatalog";
import { VoicePracticeControl } from "../../voice/VoicePracticeControl";
import { VoiceStorage } from "../../voice/VoiceStorage";

vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  Link: "a",
}));

const mocks = vi.hoisted(() => ({ command: vi.fn(async (_command: unknown) => undefined) }));
const listeners = new Set<(event: VoiceEvent) => void>();

const voiceState = (ready: boolean): VoiceState => ({
  preferences: {
    enabled: true,
    global: false,
    paused: false,
    shortcut: "Alt+V",
    language: "en",
    model: ready ? "model-en" : null,
    device: null,
    previewMain: true,
    previewFloaty: true,
    previewExternal: false,
    waveform: true,
    cleanup: "off",
  },
  models: ready
    ? [
        {
          id: "model-en",
          name: "English model",
          bytes: 100,
          languages: ["English"],
          live: false,
          installed: true,
          external: false,
          license: "Test",
          repository: "https://example.test/model",
        },
        {
          id: "speech-detector",
          name: "Speech detector",
          bytes: 1,
          languages: [],
          live: false,
          installed: true,
          external: false,
          license: "Test",
          repository: "https://example.test/detector",
        },
      ]
    : [],
  recommended: null,
  devices: [],
  microphone: "granted",
  shortcutActive: false,
  download: null,
  status: "idle",
  sessionId: null,
  scanning: false,
  error: null,
  externalDelivery: "automatic",
});

function emit(event: VoiceEvent) {
  for (const listener of listeners) listener(event);
}

function makeEditorProps(onInsertFinal = vi.fn(() => true)) {
  const snapshot = { value: "draft", cursor: 5, terminalContextIds: [], editorState: {} as never };
  return {
    owner: "main-editor",
    focusedRef: { current: true },
    readSnapshot: () => snapshot,
    onInsertFinal,
    onInsertHere: vi.fn(() => true),
    onPreviewChange: vi.fn(),
    onRecordingChange: vi.fn(),
  };
}

describe("ComposerMicButton local voice bridge", () => {
  beforeEach(() => {
    listeners.clear();
    mocks.command.mockClear();
    window.desktopBridge = {
      voice: {
        getState: vi.fn(async () => voiceState(false)),
        subscribe: vi.fn((listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        }),
        command: mocks.command,
      },
    } as never;
    useVoiceStore.setState({ available: true, state: voiceState(false), error: null });
  });

  afterEach(() => {
    delete window.desktopBridge;
    useVoiceStore.setState({ available: false, state: null, error: null });
  });

  it("exposes stop once capture starts even before inference is ready", async () => {
    const onStop = vi.fn();
    const state = voiceState(true);
    useVoiceStore.setState({ state: { ...state, sessionId: "warm" } });
    const view = await render(
      <ComposerListeningBar status="starting" onStop={onStop} onCancel={vi.fn()} />,
    );
    const stop = view.getByRole("button", { name: "Stop dictation and insert text" });
    expect(stop.query()).toBeNull();
    useVoiceStore.setState({ state: { ...state, sessionId: "warm", warmingUp: true } });
    await stop.click();
    expect(onStop).toHaveBeenCalledOnce();
  });

  it("separates language matches from measured recommendations and disables incompatible choices", async () => {
    const state = voiceState(true);
    state.recommended = "model-en";
    state.preferences.model = null;
    state.models.push({ ...state.models[0]!, id: "other", name: "Other", compatible: false });
    const view = await render(<VoiceModelCatalog state={state} />);
    expect(view.getByText("Recommended", { exact: true }).query()).toBeNull();
    await view.getByRole("switch", { name: "Prefer live previews when available" }).click();
    expect(mocks.command).toHaveBeenCalledWith({
      type: "configure",
      preferences: { preferLive: true },
    });
    await view.getByText("Browse all 2 speech models").click();
    await expect
      .element(view.getByRole("button", { name: "Use this model" }).nth(1))
      .toBeDisabled();
    await view.rerender(
      <VoiceModelCatalog state={{ ...state, measuredRecommendation: "model-en" }} />,
    );
    await expect.element(view.getByText("Recommended", { exact: true })).toBeVisible();
  });

  it("shows only the current practice preview and replaces it with the final result", async () => {
    const view = await render(<VoicePracticeControl />);
    await view.getByRole("button", { name: "Test microphone" }).click();
    await vi.waitFor(() =>
      expect(mocks.command).toHaveBeenCalledWith(
        expect.objectContaining({ type: "start", practice: true }),
      ),
    );
    const start = mocks.command.mock.calls.at(-1)?.[0];
    if (!start || typeof start !== "object" || !("id" in start) || typeof start.id !== "string")
      throw new Error("Missing practice session");
    const { id } = start;
    emit({ type: "partial", id: "other", stable: "wrong", tentative: "" });
    expect(view.getByText("wrong").query()).toBeNull();
    emit({ type: "partial", id, stable: "Testing ", tentative: "one" });
    await expect.element(view.getByText("Testing one")).toBeVisible();
    emit({ type: "final", id, text: "Testing two." });
    await expect.element(view.getByText(/Testing two\./)).toBeVisible();
    expect(view.getByText("Testing one").query()).toBeNull();
  });

  it("requests chat and external model consent separately", async () => {
    const state = voiceState(true);
    state.preferences.cleanup = "local";
    useVoiceStore.setState({ state });
    const screen = await render(<VoiceCleanupSettings />);
    const chat = screen.getByRole("switch", { name: "Allow text model cleanup in chat" });
    const external = screen.getByRole("switch", { name: "Allow text model cleanup in other apps" });
    await expect.element(chat).toBeDisabled();
    useVoiceStore.setState({ state: { ...state, cleanupDestination: "Local Ollama" } });
    await chat.click();
    expect(mocks.command).toHaveBeenCalledWith({
      type: "cleanup-consent",
      scope: "chat",
      enabled: true,
    });
    expect(external.query()).toBeNull();
    useVoiceStore.setState({
      state: { ...state, cleanupDestination: "Local Ollama", cleanupAllowed: true },
    });
    await external.click();
    expect(mocks.command).toHaveBeenCalledWith({
      type: "cleanup-consent",
      scope: "external",
      enabled: true,
    });
  });

  it("uses the recording id when opting out of a pending cleanup", async () => {
    useVoiceStore.setState({ state: { ...voiceState(true), cleaning: true, sessionId: "owned" } });
    const screen = await render(
      <ComposerListeningBar status="finalizing" onStop={vi.fn()} onCancel={vi.fn()} />,
    );
    await screen.getByRole("button", { name: "Use original" }).click();
    expect(mocks.command).toHaveBeenCalledWith({ type: "use-original", id: "owned" });
  });

  it("uses opaque folder ids and preserves cancelled partial downloads", async () => {
    const state = voiceState(true);
    state.storage = {
      freeBytes: 10000000,
      managedBytes: 5000000,
      folders: [{ id: "opaque", name: "Models" }],
      forgotten: [],
      partials: { whisper: 5000000 },
    };
    const screen = await render(<VoiceStorage state={state} />);
    await screen.getByText(/used by bigbud/).click();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    try {
      await screen.getByRole("button", { name: "Discard" }).click();
    } finally {
      confirm.mockRestore();
    }
    expect(mocks.command).not.toHaveBeenCalled();
    await screen.getByRole("button", { name: "Forget folder" }).click();
    expect(mocks.command).toHaveBeenCalledWith({
      type: "storage",
      action: "forget-folder",
      key: "opaque",
    });
    await screen.getByRole("button", { name: "Resume" }).click();
    expect(mocks.command).toHaveBeenCalledWith({ type: "install", model: "whisper" });
  });

  it("keeps the existing mic actionable and opens setup when no model is ready", async () => {
    const screen = await render(<ComposerMicButton {...makeEditorProps()} />);
    await screen.getByRole("button", { name: "Set up or start bigbud voice" }).click();
    await vi.waitFor(() => expect(mocks.command).toHaveBeenCalledWith({ type: "setup" }));
  });

  it("routes a shortcut to permission setup instead of starting before first consent", async () => {
    useVoiceStore.setState({ state: { ...voiceState(true), microphone: "not-determined" } });
    const props = makeEditorProps();
    await render(<ComposerMicButton {...props} />);
    emit({ type: "shortcut", owner: props.owner, activationId: "press" });
    await vi.waitFor(() => expect(mocks.command).toHaveBeenCalledWith({ type: "setup" }));
    expect(mocks.command).not.toHaveBeenCalledWith(expect.objectContaining({ type: "start" }));
    expect(props.onRecordingChange).not.toHaveBeenCalledWith(true);
  });

  it("opens guided model repair instead of starting when the detector is missing", async () => {
    const incomplete = voiceState(true);
    incomplete.models = incomplete.models.filter((model) => model.id !== "speech-detector");
    useVoiceStore.setState({ available: true, state: incomplete });
    const screen = await render(<ComposerMicButton {...makeEditorProps()} />);

    await screen.getByRole("button", { name: "Set up or start bigbud voice" }).click();
    await vi.waitFor(() => expect(mocks.command).toHaveBeenCalledWith({ type: "setup" }));
    expect(
      mocks.command.mock.calls.some(([command]) => (command as { type: string }).type === "start"),
    ).toBe(false);
  });

  it("cancels the owned session when the composer target unmounts", async () => {
    const onInsertFinal = vi.fn(() => true);
    const screen = await render(<ComposerMicButton {...makeEditorProps(onInsertFinal)} />);
    useVoiceStore.setState({ available: true, state: voiceState(true) });
    await screen.getByRole("button", { name: "Set up or start bigbud voice" }).click();
    const startCommand = mocks.command.mock.calls.find(
      ([command]) => (command as { type: string }).type === "start",
    )?.[0] as { id: string };

    await screen.unmount();
    expect(mocks.command).toHaveBeenCalledWith({ type: "cancel", id: startCommand.id });
    emit({ type: "final", id: startCommand.id, text: "Late text" });
    expect(onInsertFinal).not.toHaveBeenCalled();
  });

  it("hides previews after focus loss and does not restore them from stale partials", async () => {
    const props = makeEditorProps();
    useVoiceStore.setState({ available: true, state: voiceState(true) });
    const screen = await render(<ComposerMicButton {...props} />);

    await screen.getByRole("button", { name: "Set up or start bigbud voice" }).click();
    const startCommand = mocks.command.mock.calls.find(
      ([command]) => (command as { type: string }).type === "start",
    )?.[0] as { id: string };
    emit({ type: "partial", id: startCommand.id, stable: "live", tentative: " preview" });
    expect(props.onPreviewChange).toHaveBeenLastCalledWith({
      stable: "live",
      tentative: " preview",
    });

    props.focusedRef.current = false;
    document.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    expect(props.onPreviewChange).toHaveBeenLastCalledWith(null);
    emit({ type: "partial", id: startCommand.id, stable: "stale", tentative: " preview" });
    expect(props.onPreviewChange).toHaveBeenLastCalledWith(null);
  });

  it("routes the final transcript to recovery after its owner loses focus", async () => {
    const onInsertFinal = vi.fn(() => true);
    const props = makeEditorProps(onInsertFinal);
    useVoiceStore.setState({ available: true, state: voiceState(true) });
    const screen = await render(<ComposerMicButton {...props} />);

    await screen.getByRole("button", { name: "Set up or start bigbud voice" }).click();
    const startCommand = mocks.command.mock.calls.find(
      ([command]) => (command as { type: string }).type === "start",
    )?.[0] as { id: string };
    props.focusedRef.current = false;
    document.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    emit({ type: "final", id: startCommand.id, text: "Final text" });

    expect(onInsertFinal).not.toHaveBeenCalled();
    await expect.element(screen.getByRole("alert")).toMatchTextContent("Final text");
  });

  it("keeps previews out of the editor and inserts only the matching final result", async () => {
    const onInsertFinal = vi.fn(() => true);
    const props = makeEditorProps(onInsertFinal);
    useVoiceStore.setState({ available: true, state: voiceState(true) });
    const screen = await render(<ComposerMicButton {...props} />);

    await screen.getByRole("button", { name: "Set up or start bigbud voice" }).click();
    const startCommand = mocks.command.mock.calls.find(
      ([command]) => (command as { type: string }).type === "start",
    )?.[0] as { id: string };
    expect(startCommand.id).toBeTruthy();
    expect(onInsertFinal).not.toHaveBeenCalled();

    emit({ type: "partial", id: startCommand.id, stable: "revisable", tentative: " words" });
    expect(onInsertFinal).not.toHaveBeenCalled();
    emit({ type: "final", id: startCommand.id, text: "Final text" });
    await vi.waitFor(() =>
      expect(onInsertFinal).toHaveBeenCalledWith(
        "Final text",
        expect.objectContaining({ value: "draft" }),
      ),
    );
  });
});
