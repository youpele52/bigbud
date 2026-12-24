import { useEffect, useRef, useState } from "react";

import { Button } from "../ui/button";
import { Input } from "../ui/input";

function formatShortcut(event: KeyboardEvent) {
  const key = event.key;
  if (["Alt", "Control", "Meta", "Shift"].includes(key)) return null;
  const isMac = /mac/i.test(navigator.platform);
  const modifiers: string[] = [];
  if (event.ctrlKey) modifiers.push("Control");
  if (event.metaKey) modifiers.push(isMac ? "Command" : "Meta");
  if (event.altKey) modifiers.push(isMac ? "Option" : "Alt");
  if (event.shiftKey) modifiers.push("Shift");
  if (modifiers.length === 0) return "";
  const normalizedKey = /^(Key[A-Z]|Digit[0-9])$/.test(event.code)
    ? event.code.replace(/^(Key|Digit)/, "")
    : event.code === "Space"
      ? "Space"
      : key;
  return [...modifiers, normalizedKey].join("+");
}

export function VoiceShortcutRecorder({
  value,
  currentValue,
  onChange,
  onSave,
  onRecordingChange,
  disabled = false,
}: {
  value: string;
  currentValue: string;
  onChange: (value: string) => void;
  onSave: () => void;
  onRecordingChange?: (active: boolean) => void;
  disabled?: boolean;
}) {
  const [recording, setRecording] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const recordingChangeRef = useRef(onRecordingChange);
  recordingChangeRef.current = onRecordingChange;

  useEffect(() => {
    if (!recording) return;
    const timeout = window.setTimeout(() => {
      setRecording(false);
      setMessage("Shortcut recording timed out. Your saved shortcut is unchanged.");
    }, 30_000);
    recordingChangeRef.current?.(true);
    return () => {
      window.clearTimeout(timeout);
      recordingChangeRef.current?.(false);
    };
  }, [recording]);

  const stopRecording = (notice: string) => {
    setRecording(false);
    setMessage(notice);
  };

  return (
    <div className="@container w-full space-y-1.5">
      <div className="grid grid-cols-1 items-center gap-2 @[30rem]:grid-cols-2">
        <Input
          ref={inputRef}
          value={recording ? "Press a shortcut…" : value}
          onChange={(event) => onChange(event.target.value)}
          onBlur={() => {
            if (recording) stopRecording("Recording canceled because focus changed.");
          }}
          onKeyDown={(event) => {
            if (!recording) return;
            event.preventDefault();
            if (event.key === "Escape") {
              setRecording(false);
              setMessage("Shortcut recording canceled.");
              return;
            }
            const chord = formatShortcut(event.nativeEvent);
            if (chord === "") {
              setMessage("Include a modifier such as Option/Alt, Control, or Command.");
              return;
            }
            if (!chord) return;
            onChange(chord);
            setRecording(false);
            setMessage(`Recorded ${chord}. Save to check availability.`);
          }}
          aria-label="Voice shortcut"
          aria-describedby="voice-shortcut-recording-status"
          data-keybinding-recorder={recording ? "" : undefined}
          placeholder="Option+V"
          readOnly={recording}
          disabled={disabled}
        />
        <div className="grid grid-cols-3 gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={disabled}
            onClick={() => {
              setMessage(null);
              setRecording(true);
              inputRef.current?.focus();
            }}
          >
            Record
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={disabled || !value.trim() || value === currentValue}
            onClick={() => {
              setRecording(false);
              onSave();
            }}
          >
            Save
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={disabled || value === "Alt+V"}
            onClick={() => {
              setRecording(false);
              onChange("Alt+V");
              setMessage("Save to restore the default shortcut.");
            }}
          >
            Reset
          </Button>
        </div>
      </div>
      <p
        id="voice-shortcut-recording-status"
        className="text-xs text-muted-foreground"
        aria-live="polite"
      >
        {message ?? (recording ? "Press Escape to cancel. A modifier is required." : "")}
      </p>
    </div>
  );
}
