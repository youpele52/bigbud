import { Link } from "@tanstack/react-router";
import { useEffect } from "react";
import { useVoiceStore } from "../../stores/voice/voice.store";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { SettingsRow } from "../settings/settingsLayout";
import { runVoiceCommand } from "./voiceCommands";

export function VoiceCleanupSettings() {
  const state = useVoiceStore((s) => s.state);
  const enabled = state?.preferences.cleanup === "local";
  useEffect(() => {
    if (enabled) void runVoiceCommand({ type: "cleanup-status" });
  }, [enabled]);
  if (!enabled) return null;
  const label = state?.cleanupDestination;
  return (
    <>
      <SettingsRow
        title="Check repeated phrases with a text model"
        description={
          label
            ? `Send final English text to ${label}, your text generation model, only when local rules find a possible repeat. Only that text is sent; audio stays on this device. Your provider may retain the text and charge for usage.`
            : "Uses your text generation model. Finish a chat turn or choose one in Settings → AI; until then, offline rules are used."
        }
        control={
          <Switch
            tone="success"
            aria-label="Allow text model cleanup in chat"
            checked={!!state?.cleanupAllowed}
            disabled={!label}
            onCheckedChange={(value) =>
              void runVoiceCommand({
                type: "cleanup-consent",
                scope: "chat",
                enabled: Boolean(value),
              })
            }
          />
        }
      >
        <div className="flex items-center gap-3 text-xs">
          <Link
            to="/settings/ai"
            hash="text-generation-model"
            className="underline underline-offset-4"
          >
            Text generation settings
          </Link>
          <Button
            size="xs"
            variant="ghost"
            onClick={() => void runVoiceCommand({ type: "cleanup-status" })}
          >
            Refresh
          </Button>
        </div>
      </SettingsRow>
      {state?.cleanupAllowed ? (
        <SettingsRow
          title="Also check dictation in other apps"
          description="Only for verified text fields. Permission expires when you quit or change providers."
          control={
            <Switch
              tone="success"
              aria-label="Allow text model cleanup in other apps"
              checked={!!state.externalCleanupAllowed}
              onCheckedChange={(value) =>
                void runVoiceCommand({
                  type: "cleanup-consent",
                  scope: "external",
                  enabled: Boolean(value),
                })
              }
            />
          }
        />
      ) : null}
    </>
  );
}
