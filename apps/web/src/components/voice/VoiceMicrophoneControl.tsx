import { useState } from "react";
import { isMacPlatform, isWindowsPlatform } from "../../lib/utils";
import { Button } from "../ui/button";
import { VoicePracticeControl } from "./VoicePracticeControl";
import { runVoiceCommand } from "./voiceCommands";
import { microphoneNeedsAccess } from "./voiceReadiness.logic";

export function VoiceMicrophoneControl({ status }: { status: string | undefined }) {
  const [attempt, setAttempt] = useState<"idle" | "pending" | "finished">("idle");
  const mac = typeof navigator !== "undefined" && isMacPlatform(navigator.platform);
  const windowsSettings =
    typeof navigator !== "undefined" &&
    isWindowsPlatform(navigator.platform) &&
    !!status &&
    microphoneNeedsAccess(status);
  const denied = mac && status === "denied";
  const restricted = mac && status === "restricted";
  const request = mac && (status === "not-determined" || status === "unknown");
  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground" role="status">
        {windowsSettings
          ? "Allow desktop apps to use your microphone in Windows Privacy settings, then return here."
          : denied
            ? "Allow bigbud in System Settings → Privacy & Security → Microphone, then return here. If needed, quit and reopen this copy of bigbud."
            : restricted
              ? "Microphone access is restricted by macOS. Check Screen Time or contact your device administrator."
              : request
                ? "Allow microphone access to use dictation. Granting access does not start recording."
                : `Microphone status: ${status ?? "checking"}`}
      </p>
      <Button
        size="sm"
        variant="outline"
        disabled={!status || attempt === "pending"}
        onClick={async () => {
          setAttempt("pending");
          await runVoiceCommand({ type: "permission" });
          setAttempt("finished");
        }}
      >
        {denied || windowsSettings
          ? "Open Microphone Settings"
          : request
            ? "Allow microphone access"
            : "Check microphone access"}
      </Button>
      {request && attempt === "finished" ? (
        <p role="alert" className="text-xs text-amber-600 dark:text-amber-400">
          macOS did not confirm microphone access. Quit bigbud, reopen it from the Mac desktop, and
          try again. If you’re developing over SSH, stop and restart the desktop dev command first.
        </p>
      ) : null}
      {status && !microphoneNeedsAccess(status) ? <VoicePracticeControl /> : null}
    </div>
  );
}
