import { useSettings, useUpdateSettings } from "../../hooks/useSettings";
import { Switch } from "../ui/switch";
import { SettingResetButton, SettingsRow, SettingsSection } from "./settingsLayout";
import { GeneralSettingsGreetingName } from "./GeneralSettingsGreetingName";

export function GeneralSettingsSection() {
  const settings = useSettings();
  const { updateSettings } = useUpdateSettings();

  return (
    <SettingsSection title="General">
      <GeneralSettingsGreetingName />
      <SettingsRow
        title="Open web links in bigbud"
        description="Open web links from terminal, chat, and help in the in-app browser. Turn off to use your system default browser (a new tab in the web app)."
        resetAction={
          !settings.openWebLinksInApp ? (
            <SettingResetButton
              label="web link browser"
              onClick={() => updateSettings({ openWebLinksInApp: true })}
            />
          ) : null
        }
        control={
          <Switch
            tone="success"
            checked={settings.openWebLinksInApp}
            onCheckedChange={(checked) => updateSettings({ openWebLinksInApp: Boolean(checked) })}
            aria-label="Open web links in bigbud"
          />
        }
      />
    </SettingsSection>
  );
}
