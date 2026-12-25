import {
  DEFAULT_MOMENTS_MODE,
  MOMENTS_MODES,
  type MomentsMode,
} from "@bigbud/contracts/core/settings.moments";
import { useState } from "react";

import { useSettings } from "../../hooks/useSettings";
import { ensureNativeApi } from "../../rpc/nativeApi";
import { applySettingsUpdated } from "../../rpc/serverState";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { toastManager } from "../ui/toast";
import { SettingResetButton, SettingsRow } from "./settingsLayout";

export const MOMENTS_MODE_LABELS: Readonly<Record<MomentsMode, string>> = {
  on: "On",
  still: "Still only",
  off: "Off",
};

const isMomentsMode = (value: unknown): value is MomentsMode =>
  (MOMENTS_MODES as readonly unknown[]).includes(value);

/** Appearance → Moments: a server setting, so desktop and every mobile-web client follow it. */
export function AppearanceMomentsRow() {
  const mode = useSettings((settings) => settings.moments);
  const [saving, setSaving] = useState(false);
  const save = async (moments: MomentsMode) => {
    if (moments === mode) return;
    setSaving(true);
    try {
      // Same path as the greeting name: only acknowledge the persisted value.
      applySettingsUpdated(await ensureNativeApi().server.updateSettings({ moments }));
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Unable to save Moments",
        description: error instanceof Error ? error.message : "Reconnect and try again.",
      });
    } finally {
      setSaving(false);
    }
  };
  return (
    <SettingsRow
      title="Moments"
      description="Occasional messages and touches on the new chat screen, such as a New Year greeting. Still only keeps them without animation. Mobile web connected to this computer follows this setting."
      resetAction={
        mode !== DEFAULT_MOMENTS_MODE ? (
          <SettingResetButton label="moments" onClick={() => void save(DEFAULT_MOMENTS_MODE)} />
        ) : null
      }
      control={
        <Select
          value={mode}
          disabled={saving}
          onValueChange={(value) => {
            if (isMomentsMode(value)) void save(value);
          }}
        >
          <SelectTrigger
            variant="muted-outline"
            className="w-full sm:w-40"
            aria-label="Moments preference"
          >
            <SelectValue>{MOMENTS_MODE_LABELS[mode]}</SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {MOMENTS_MODES.map((value) => (
              <SelectItem hideIndicator key={value} value={value}>
                {MOMENTS_MODE_LABELS[value]}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}
