import { useEffect, useState } from "react";

import { canOpenVoiceSettings } from "../voice/voiceAvailability";
import { useVoiceStore } from "../../stores/voice/voice.store";
import { Button } from "../ui/button";
import { SettingsRow, SettingsSection } from "./settingsLayout";

const LEGACY_STT_STORAGE_KEY = "bigbud:stt:v2";
const DISMISSED_STORAGE_KEY = "bigbud:stt-migration-dismissed:v1";

export function LegacySttMigrationNotice() {
  const [hasLegacyRecord, setHasLegacyRecord] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [storageBlocked, setStorageBlocked] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    try {
      setHasLegacyRecord(window.localStorage.getItem(LEGACY_STT_STORAGE_KEY) !== null);
      setDismissed(window.localStorage.getItem(DISMISSED_STORAGE_KEY) === "true");
    } catch {
      setStorageBlocked(true);
    }
  }, []);

  const dismiss = () => {
    setDismissed(true);
    try {
      window.localStorage.setItem(DISMISSED_STORAGE_KEY, "true");
    } catch {
      // Keep dismissal for this view without blocking General settings.
    }
  };

  const removeLegacyRecord = async () => {
    const message =
      "Remove only the old bigbud speech-to-text record from this browser profile? This does not revoke the API key with OpenAI or remove credentials stored by other apps or websites.";
    const confirmed = window.desktopBridge?.confirm
      ? await window.desktopBridge.confirm(message)
      : window.confirm(message);
    if (!confirmed) return;

    try {
      window.localStorage.removeItem(LEGACY_STT_STORAGE_KEY);
      setHasLegacyRecord(window.localStorage.getItem(LEGACY_STT_STORAGE_KEY) !== null);
      setError(null);
    } catch {
      setError("Browser storage is unavailable. The old record was not removed.");
    }
  };

  if (storageBlocked) {
    return (
      <SettingsSection title="Speech-to-text migration">
        <p className="p-4 text-xs text-muted-foreground">
          bigbud could not inspect this profile’s local storage. Existing speech-to-text credentials
          were not read or changed. Allow site storage to review or remove the old record.
        </p>
      </SettingsSection>
    );
  }
  if (!hasLegacyRecord) return null;

  return (
    <SettingsSection title="Speech-to-text migration">
      {dismissed ? (
        <SettingsRow
          title="Old speech-to-text credentials"
          description="The legacy OpenAI speech-to-text record remains stored in this browser profile. It is not used by bigbud voice. Removing it does not revoke the key with OpenAI or affect other apps or websites."
          control={
            <Button size="sm" variant="outline" onClick={() => void removeLegacyRecord()}>
              Remove old record
            </Button>
          }
        />
      ) : (
        <div className="space-y-3 p-4 sm:p-5">
          <div>
            <h3 className="text-sm font-medium">
              Old speech-to-text data may still be stored here
            </h3>
            <p className="mt-1 text-xs text-muted-foreground">
              bigbud no longer uses the old OpenAI transcription path. This notice checks only
              whether its origin-local record exists; credentials were not parsed, sent, or logged.
              You can keep it or explicitly remove that record from this profile.
            </p>
          </div>
          {error ? (
            <p className="text-xs text-destructive" role="alert">
              {error}
            </p>
          ) : null}
          <div className="flex flex-wrap justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={dismiss}>
              Keep stored data
            </Button>
            <Button size="sm" variant="outline" onClick={() => void removeLegacyRecord()}>
              Remove old STT credentials from this device
            </Button>
          </div>
        </div>
      )}
      {dismissed && error ? (
        <p className="px-4 pb-4 text-xs text-destructive" role="alert">
          {error}
        </p>
      ) : null}
      {canOpenVoiceSettings() ? (
        <p className="px-4 pb-4 sm:px-5">
          <Button size="xs" variant="ghost" onClick={() => useVoiceStore.getState().openSetup()}>
            Set up bigbud voice
          </Button>
        </p>
      ) : null}
    </SettingsSection>
  );
}
