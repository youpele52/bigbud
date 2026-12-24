import { DEFAULT_UNIFIED_SETTINGS } from "@bigbud/contracts/settings";

import { useSettings, useUpdateSettings } from "../../hooks/useSettings";
import { Switch } from "../ui/switch";
import { SettingResetButton, SettingsRow, SettingsSection } from "./settingsLayout";

/** OD4 kill switch for agent-chosen models, plus the cross-project fallback thread switch. */
export function DelegatedThreadsSettingsSection() {
  const choice = useSettings((settings) => settings.delegatedThreadModelChoice);
  const fallbackThreads = useSettings((settings) => settings.workspaceFallbackThreads);
  const { updateSettings } = useUpdateSettings();
  const agentChooses = choice === "agent";

  return (
    <SettingsSection title="Delegated threads">
      <SettingsRow
        title="Let agents choose models for delegated threads"
        description="Agents may request a provider and model for threads they create. Only models you can use are accepted; otherwise the parent thread's model is used."
        searchTerms={["delegate", "child", "tributary", "model", "provider", "agent"]}
        resetAction={
          choice !== DEFAULT_UNIFIED_SETTINGS.delegatedThreadModelChoice ? (
            <SettingResetButton
              label="delegated thread model choice"
              onClick={() =>
                updateSettings({
                  delegatedThreadModelChoice: DEFAULT_UNIFIED_SETTINGS.delegatedThreadModelChoice,
                })
              }
            />
          ) : undefined
        }
        control={
          <Switch
            tone="success"
            checked={agentChooses}
            onCheckedChange={(checked) =>
              updateSettings({ delegatedThreadModelChoice: checked ? "agent" : "parent" })
            }
            aria-label="Let agents choose models for delegated threads"
          />
        }
      />
      <SettingsRow
        title="Start threads in projects this thread cannot reach"
        description="When a thread cannot work in another project you name, start a thread in that project for the task and report back here. Turn off to get an explanation instead."
        searchTerms={["delegate", "project", "workspace", "fallback", "cross-project"]}
        resetAction={
          fallbackThreads !== DEFAULT_UNIFIED_SETTINGS.workspaceFallbackThreads ? (
            <SettingResetButton
              label="project fallback threads"
              onClick={() =>
                updateSettings({
                  workspaceFallbackThreads: DEFAULT_UNIFIED_SETTINGS.workspaceFallbackThreads,
                })
              }
            />
          ) : undefined
        }
        control={
          <Switch
            tone="success"
            checked={fallbackThreads}
            onCheckedChange={(checked) =>
              updateSettings({ workspaceFallbackThreads: Boolean(checked) })
            }
            aria-label="Start threads in projects this thread cannot reach"
          />
        }
      />
    </SettingsSection>
  );
}
