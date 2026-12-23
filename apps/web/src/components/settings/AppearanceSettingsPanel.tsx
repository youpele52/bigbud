import {
  DEFAULT_UNIFIED_SETTINGS,
  DESKTOP_WINDOW_MATERIALS,
  type DesktopWindowMaterial,
} from "@bigbud/contracts/settings";
import { useSettings, useUpdateSettings } from "../../hooks/useSettings";
import { isMacDesktopWindowMaterialSupported } from "../../hooks/useWindowMaterial";
import { appIcons, activeIcon, type AppIcon } from "@bigbud/shared/appIcon";
import { iconUrls, useAppIcon, saveIcon, defaultIcon } from "../../hooks/useAppIcon";
import { useTheme } from "../../hooks/useTheme";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import {
  SettingResetButton,
  SettingsRow,
  SettingsSection,
  SettingsPageContainer,
} from "./settingsLayout";
const THEME_OPTIONS = [
  {
    value: "system",
    label: "System",
  },
  {
    value: "light",
    label: "Light",
  },
  {
    value: "dark",
    label: "Dark",
  },
] as const;

const WINDOW_MATERIAL_OPTIONS: Array<{ value: DesktopWindowMaterial; label: string }> = [
  {
    value: DESKTOP_WINDOW_MATERIALS[0],
    label: "Automatic",
  },
  {
    value: DESKTOP_WINDOW_MATERIALS[1],
    label: "Solid",
  },
  {
    value: DESKTOP_WINDOW_MATERIALS[2],
    label: "Translucent",
  },
];

function WindowMaterialRow() {
  const settings = useSettings();
  const { updateSettings } = useUpdateSettings();
  return (
    <SettingsRow
      title="Window Material"
      description="Automatic follows your Mac’s transparency and contrast preferences on macOS 26 or later, and uses Solid on older versions. Applies to the whole window, including the chat, panels, and settings, without changing your light or dark theme."
      resetAction={
        settings.windowMaterial !== DEFAULT_UNIFIED_SETTINGS.windowMaterial ? (
          <SettingResetButton
            label="window material"
            onClick={() =>
              updateSettings({
                windowMaterial: DEFAULT_UNIFIED_SETTINGS.windowMaterial,
              })
            }
          />
        ) : null
      }
      control={
        <Select
          value={settings.windowMaterial}
          onValueChange={(value) => {
            if (
              value === DESKTOP_WINDOW_MATERIALS[0] ||
              value === DESKTOP_WINDOW_MATERIALS[1] ||
              value === DESKTOP_WINDOW_MATERIALS[2]
            ) {
              updateSettings({ windowMaterial: value });
            }
          }}
        >
          <SelectTrigger
            variant="muted-outline"
            className="w-full sm:w-40"
            aria-label="Window material preference"
          >
            <SelectValue>
              {WINDOW_MATERIAL_OPTIONS.find((option) => option.value === settings.windowMaterial)
                ?.label ?? "Automatic"}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {WINDOW_MATERIAL_OPTIONS.map((option) => (
              <SelectItem hideIndicator key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}

export function AppearanceSettingsPanel() {
  const { theme, setTheme } = useTheme();
  const { preference, error, seasonal } = useAppIcon();
  const selectedIcon = activeIcon(preference);
  return (
    <SettingsPageContainer>
      <SettingsSection title="Appearance">
        <SettingsRow
          title="Theme"
          description="Choose how bigbud looks across the app."
          resetAction={
            theme !== "system" ? (
              <SettingResetButton label="theme" onClick={() => setTheme("system")} />
            ) : null
          }
          control={
            <Select
              value={theme}
              onValueChange={(value) => {
                if (value === "system" || value === "light" || value === "dark") {
                  setTheme(value);
                }
              }}
            >
              <SelectTrigger
                variant="muted-outline"
                className="w-full sm:w-40"
                aria-label="Theme preference"
              >
                <SelectValue>
                  {THEME_OPTIONS.find((option) => option.value === theme)?.label ?? "System"}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {THEME_OPTIONS.map((option) => (
                  <SelectItem hideIndicator key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          }
        />

        {isMacDesktopWindowMaterialSupported() ? <WindowMaterialRow /> : null}
        <SettingsRow
          title="App icon"
          description="Saved on this device. Pinned shortcuts and some desktops, including Wayland, may keep the original icon."
          resetAction={
            preference.icon !== defaultIcon.icon || preference.seasonal ? (
              <SettingResetButton label="app icon" onClick={() => saveIcon(defaultIcon)} />
            ) : null
          }
        >
          <fieldset aria-label="App icon" className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {(Object.keys(appIcons) as AppIcon[]).map((icon) => (
              <label
                key={icon}
                className="flex cursor-pointer flex-col items-center gap-1 rounded-xl border p-2 text-sm hover:bg-muted has-checked:border-primary has-checked:bg-primary/10 has-focus-visible:ring-2"
              >
                <input
                  className="sr-only"
                  type="radio"
                  name="app-icon"
                  checked={selectedIcon === icon}
                  onChange={() => saveIcon({ icon, seasonal: false })}
                />
                <img src={iconUrls[icon]} alt="" className="size-16" />
                {appIcons[icon]}
              </label>
            ))}
          </fieldset>
          {error && (
            <p role="alert" className="mt-2 text-xs text-destructive">
              Could not save your app icon.
            </p>
          )}
        </SettingsRow>
        <SettingsRow
          title="Seasonal icon"
          description={
            seasonal
              ? `Santa bud is active. ${appIcons[preference.icon]} returns on December 27. Choosing an icon turns this off.`
              : "Use Santa bud December 1–26, then return to your chosen icon."
          }
          control={
            <Switch
              aria-label="Seasonal icon"
              checked={preference.seasonal}
              onCheckedChange={(seasonal) => saveIcon({ ...preference, seasonal })}
            />
          }
        />
      </SettingsSection>
    </SettingsPageContainer>
  );
}
