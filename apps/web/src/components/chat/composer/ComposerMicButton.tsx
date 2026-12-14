import { MicIcon } from "lucide-react";
import { useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import type { Ref, RefObject } from "react";

import type { ComposerPromptEditorDictationSnapshot } from "./ComposerPromptEditor";
import type { ComposerVoiceStatus } from "./ComposerListeningBar";
import { createVoiceSessionId } from "./useComposerVoiceOwner";
import { copyTextToClipboard } from "../../../lib/clipboard/copyText";
import { useVoiceStore } from "../../../stores/voice/voice.store";
import { voiceSetupReason } from "../../voice/voiceReadiness.logic";
import { toastManager } from "../../ui/toast";
import { cn } from "~/lib/utils";

export interface ComposerMicButtonHandle {
  stopRecording: () => void;
  cancelRecording: () => void;
}

interface ComposerMicButtonProps {
  owner: string;
  focusedRef: RefObject<boolean | null>;
  readSnapshot: () => ComposerPromptEditorDictationSnapshot | null;
  onInsertFinal: (text: string, snapshot: ComposerPromptEditorDictationSnapshot) => boolean;
  onInsertHere: (text: string) => boolean;
  previewEnabled?: boolean;
  onPreviewChange?: (preview: { stable: string; tentative: string } | null) => void;
  onRecordingChange?: (isRecording: boolean) => void;
  onStatusChange?: (status: ComposerVoiceStatus | null) => void;
  disabled?: boolean;
  ref?: Ref<ComposerMicButtonHandle>;
}

interface PendingDelivery {
  text: string;
}

export function ComposerMicButton({
  owner,
  focusedRef,
  readSnapshot,
  onInsertFinal,
  onInsertHere,
  previewEnabled = true,
  onPreviewChange,
  onRecordingChange,
  onStatusChange,
  disabled = false,
  ref,
}: ComposerMicButtonProps) {
  const available = useVoiceStore((store) => store.available);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [isStarting, setIsStarting] = useState(false);
  const [isFinalizing, setIsFinalizing] = useState(false);
  const [pendingDelivery, setPendingDelivery] = useState<PendingDelivery | null>(null);
  const activeSessionRef = useRef<string | null>(null);
  const snapshotRef = useRef<ComposerPromptEditorDictationSnapshot | null>(null);
  const targetInvalidatedRef = useRef(false);

  const clearSession = useCallback(() => {
    activeSessionRef.current = null;
    snapshotRef.current = null;
    setSessionId(null);
    setIsStarting(false);
    setIsFinalizing(false);
    onPreviewChange?.(null);
    onRecordingChange?.(false);
    onStatusChange?.(null);
  }, [onPreviewChange, onRecordingChange, onStatusChange]);

  const reportFailure = useCallback(
    (message: string) => {
      useVoiceStore.getState().setError(message);
      toastManager.add({ type: "error", title: "Voice input failed", description: message });
      clearSession();
    },
    [clearSession],
  );

  const beginRecording = useCallback(
    async (activationId?: string) => {
      const bridge = window.desktopBridge?.voice;
      if (!bridge || activeSessionRef.current || disabled) return;

      const latest = useVoiceStore.getState().state;
      if (voiceSetupReason(latest)) {
        try {
          await bridge.command({ type: "setup" });
        } catch (error) {
          reportFailure(error instanceof Error ? error.message : "Could not open voice setup.");
        }
        return;
      }

      const id = createVoiceSessionId();
      const snapshot = readSnapshot();
      if (!snapshot) return;
      snapshotRef.current = snapshot;
      targetInvalidatedRef.current = false;
      activeSessionRef.current = id;
      setSessionId(id);
      setIsStarting(true);
      setIsFinalizing(false);
      onPreviewChange?.(null);
      onRecordingChange?.(true);
      onStatusChange?.("starting");

      try {
        await bridge.command({ type: "focus", owner });
        if (activeSessionRef.current === id)
          await bridge.command({ type: "start", id, ...(activationId ? { activationId } : {}) });
      } catch (error) {
        reportFailure(error instanceof Error ? error.message : "Could not start voice input.");
      }
    },
    [
      disabled,
      onPreviewChange,
      onRecordingChange,
      onStatusChange,
      owner,
      readSnapshot,
      reportFailure,
    ],
  );

  const stopRecording = useCallback(() => {
    const id = activeSessionRef.current;
    const bridge = window.desktopBridge?.voice;
    if (!id || !bridge) return;
    setIsStarting(false);
    setIsFinalizing(true);
    onStatusChange?.("finalizing");
    void bridge.command({ type: "stop", id }).catch((error: unknown) => {
      reportFailure(error instanceof Error ? error.message : "Could not stop voice input.");
    });
  }, [onStatusChange, reportFailure]);

  const cancelRecording = useCallback(() => {
    const id = activeSessionRef.current;
    const bridge = window.desktopBridge?.voice;
    if (!id || !bridge) return;
    clearSession();
    void bridge.command({ type: "cancel", id }).catch((error: unknown) => {
      reportFailure(error instanceof Error ? error.message : "Could not cancel voice input.");
    });
  }, [clearSession, reportFailure]);

  useImperativeHandle(ref, () => ({ stopRecording, cancelRecording }), [
    cancelRecording,
    stopRecording,
  ]);

  useEffect(
    () => () => {
      const id = activeSessionRef.current;
      activeSessionRef.current = null;
      if (id) {
        void window.desktopBridge?.voice?.command({ type: "cancel", id }).catch(() => undefined);
      }
      onPreviewChange?.(null);
      onRecordingChange?.(false);
      onStatusChange?.(null);
    },
    [onPreviewChange, onRecordingChange, onStatusChange],
  );

  useEffect(() => {
    const isVoiceControl = (target: EventTarget | null) =>
      target !== null &&
      "closest" in target &&
      typeof target.closest === "function" &&
      Boolean(target.closest("[data-composer-voice-control]"));
    const invalidateTarget = () => {
      targetInvalidatedRef.current = true;
      onPreviewChange?.(null);
    };
    const handleFocusOut = (event: FocusEvent) => {
      if (!activeSessionRef.current || focusedRef.current || isVoiceControl(event.relatedTarget))
        return;
      invalidateTarget();
    };
    const handleFocusIn = (event: FocusEvent) => {
      if (!activeSessionRef.current || focusedRef.current || isVoiceControl(event.target)) return;
      invalidateTarget();
    };
    const handleWindowBlur = () => {
      if (activeSessionRef.current) invalidateTarget();
    };
    document.addEventListener("focusout", handleFocusOut);
    document.addEventListener("focusin", handleFocusIn);
    window.addEventListener("blur", handleWindowBlur);
    return () => {
      document.removeEventListener("focusout", handleFocusOut);
      document.removeEventListener("focusin", handleFocusIn);
      window.removeEventListener("blur", handleWindowBlur);
    };
  }, [focusedRef, onPreviewChange]);

  useEffect(() => {
    const bridge = window.desktopBridge?.voice;
    if (!bridge) return;
    return bridge.subscribe((event) => {
      if (event.type === "shortcut" && event.owner === owner && focusedRef.current) {
        void beginRecording(event.activationId);
        return;
      }
      const currentId = activeSessionRef.current;
      if (event.type === "partial" && event.id === currentId) {
        const nextPreview = { stable: event.stable, tentative: event.tentative };
        const canPreview = previewEnabled && focusedRef.current && !targetInvalidatedRef.current;
        onPreviewChange?.(canPreview ? nextPreview : null);
        setIsStarting(false);
        setIsFinalizing(false);
        onStatusChange?.("listening");
        return;
      }
      if (event.type === "state" && event.state.sessionId === currentId) {
        setIsStarting(event.state.status === "starting");
        setIsFinalizing(event.state.status === "finalizing");
        if (event.state.status !== "idle") onStatusChange?.(event.state.status);
        return;
      }
      if (event.type === "final" && event.id === currentId) {
        const snapshot = snapshotRef.current;
        if (!snapshot || targetInvalidatedRef.current || !onInsertFinal(event.text, snapshot)) {
          setPendingDelivery({ text: event.text });
        }
        clearSession();
        return;
      }
      if (event.type === "cancelled" && event.id === currentId) {
        clearSession();
        return;
      }
      if (event.type === "error" && (!event.id || event.id === currentId)) {
        reportFailure(event.message);
      }
    });
  }, [
    beginRecording,
    clearSession,
    focusedRef,
    onInsertFinal,
    onPreviewChange,
    onStatusChange,
    owner,
    previewEnabled,
    reportFailure,
  ]);

  const handleClick = useCallback(() => {
    if (activeSessionRef.current) {
      stopRecording();
      return;
    }
    if (isStarting || isFinalizing) return;
    void beginRecording();
  }, [beginRecording, isFinalizing, isStarting, stopRecording]);

  if (!available) return null;

  const isRecording = sessionId !== null;
  const ariaLabel = isRecording
    ? isFinalizing
      ? "Finishing dictation"
      : "Stop dictation"
    : "Set up or start bigbud voice";

  return (
    <div className="relative">
      <button
        type="button"
        disabled={disabled || isStarting || isFinalizing}
        onPointerDown={(event) => event.preventDefault()}
        onClick={handleClick}
        aria-label={ariaLabel}
        title={ariaLabel}
        className={cn(
          "flex h-9 w-9 items-center justify-center rounded-full transition-all duration-150 sm:h-8 sm:w-8",
          disabled
            ? "cursor-default text-muted-foreground/30"
            : "cursor-pointer text-muted-foreground/70 hover:bg-accent/50 hover:text-foreground/80",
        )}
      >
        <MicIcon className={cn("size-4", isRecording && "text-blue-500")} />
      </button>
      {pendingDelivery ? (
        <div
          role="alert"
          className="absolute bottom-full right-0 z-30 mb-2 w-72 rounded-lg border bg-popover p-3 text-popover-foreground shadow-lg"
        >
          <p className="text-sm font-medium">Your draft changed while you were dictating</p>
          <p className="mt-1 max-h-20 overflow-y-auto whitespace-pre-wrap text-xs text-muted-foreground">
            {pendingDelivery.text}
          </p>
          <div className="mt-3 flex justify-end gap-2">
            <button
              type="button"
              className="text-xs text-muted-foreground hover:text-foreground"
              onClick={() => {
                void copyTextToClipboard(pendingDelivery.text)
                  .then(() => setPendingDelivery(null))
                  .catch((error: unknown) =>
                    reportFailure(
                      error instanceof Error ? error.message : "Could not copy the transcript.",
                    ),
                  );
              }}
            >
              Copy
            </button>
            <button
              type="button"
              className="text-xs text-muted-foreground hover:text-foreground"
              onClick={() => setPendingDelivery(null)}
            >
              Discard
            </button>
            <button
              type="button"
              className="text-xs font-medium text-foreground hover:underline"
              onClick={() => {
                if (onInsertHere(pendingDelivery.text)) setPendingDelivery(null);
              }}
            >
              Insert here
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
