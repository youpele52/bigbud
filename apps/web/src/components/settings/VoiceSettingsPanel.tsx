import { Tabs } from "@base-ui/react/tabs";
import { Mic02Icon, HeadphonesIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import { useSettingsSearch } from "./SettingsSearch.context";
import { VoiceDictationSettings } from "./VoiceDictationSettings";
import { Fragment, useEffect, useRef, useState } from "react";
import { Mic2Icon } from "lucide-react";
import { useVoiceStore } from "../../stores/voice/voice.store";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { runVoiceCommand } from "../voice/voiceCommands";
import { isMacDesktopApp } from "../../lib/macDesktopApp";
import { MacPermissionsSummary } from "./MacPermissionsSettingsSection";
import { VoiceReadbackSettings } from "./VoiceReadbackSettings";

const tabIcons: Record<string, IconSvgElement> = {
  "Speech To Text — Dictation": Mic02Icon,
  "Text To Speech — Read aloud": HeadphonesIcon,
};

export function VoiceSettingsPanel() {
  const available = useVoiceStore((store) => store.available);
  const state = useVoiceStore((store) => store.state);
  const error = useVoiceStore((store) => store.error);
  const openSetup = useVoiceStore((store) => store.openSetup);
  const requestedScan = useRef(false);
  const [exported, setExported] = useState(false);
  const { query } = useSettingsSearch();
  const [tab, setTab] = useState("General");

  useEffect(() => {
    if (!available || requestedScan.current) return;
    requestedScan.current = true;
    void runVoiceCommand({ type: "scan" });
  }, [available]);

  if (!available) {
    return (
      <SettingsPageContainer>
        <SettingsSection title="bigbud voice" icon={<Mic2Icon className="size-3" />}>
          <SettingsRow description="Voice settings are available in the bigbud desktop app." />
        </SettingsSection>
      </SettingsPageContainer>
    );
  }

  const panels = {
    General: (
      <SettingsSection title="bigbud voice" icon={<Mic2Icon className="size-3" />}>
        <SettingsRow
          title="Activate bigbud voice"
          description="Turns on both dictation and reading assistant replies aloud. No recording starts and nothing downloads automatically."
          control={
            <Switch
              tone="success"
              checked={state?.preferences.enabled ?? false}
              onCheckedChange={(checked) =>
                void runVoiceCommand(
                  checked
                    ? { type: "activate-voice", preferences: {} }
                    : { type: "configure", preferences: { enabled: false } },
                )
              }
              aria-label="Activate bigbud voice"
            />
          }
        />
        <SettingsRow
          title={
            !state?.preferences.enabled
              ? "Voice is off"
              : state.preferences.paused
                ? "Voice is paused"
                : "Voice is active"
          }
          description={
            state?.preferences.paused
              ? "Resume to use the mic or global shortcut."
              : "Pause releases the global shortcut and stops dictation."
          }
          control={
            <Button
              size="sm"
              variant="outline"
              disabled={!state?.preferences.enabled}
              onClick={() =>
                void runVoiceCommand({
                  type: "configure",
                  preferences: { paused: !state?.preferences.paused },
                })
              }
            >
              {state?.preferences.paused ? "Resume" : "Pause"}
            </Button>
          }
        />
        <SettingsRow
          title="Setup walkthrough"
          description="Review model discovery, microphone access, the practice recording, and shortcut scope."
          control={
            <Button size="sm" variant="outline" onClick={openSetup}>
              Open setup
            </Button>
          }
        />
        {isMacDesktopApp() ? (
          <SettingsRow
            macOnly
            title="Permissions"
            description="Dictation needs Microphone access, and Accessibility to paste into other apps."
            searchTerms={["privacy", "system settings"]}
            status={<MacPermissionsSummary permissions={["microphone", "accessibility"]} />}
          />
        ) : null}
        <SettingsRow
          title="Older desktop versions"
          description={
            exported
              ? "Saved voice.json.v1-disabled beside voice.json. Current settings are unchanged."
              : "Save a separate copy of these settings with voice disabled for an older app."
          }
          control={
            <Button
              size="sm"
              variant="outline"
              disabled={exported || state?.status !== "idle" || state.settingsReadOnly}
              onClick={async () =>
                setExported(await runVoiceCommand({ type: "export-disabled-v1" }))
              }
            >
              Export disabled copy
            </Button>
          }
        />
      </SettingsSection>
    ),
    "Speech To Text — Dictation": <VoiceDictationSettings state={state} />,
    "Text To Speech — Read aloud": <VoiceReadbackSettings state={state} />,
  };
  return (
    <SettingsPageContainer>
      {query.trim() ? (
        Object.entries(panels).map(([name, panel]) => <Fragment key={name}>{panel}</Fragment>)
      ) : (
        <Tabs.Root
          value={tab}
          onValueChange={(value) => setTab(String(value))}
          className="space-y-6"
        >
          <Tabs.List
            aria-label="Voice settings"
            className="grid grid-cols-3 rounded-lg bg-muted p-1"
          >
            {Object.keys(panels).map((name) => (
              <Tabs.Tab
                key={name}
                value={name}
                className="inline-flex items-center justify-center gap-1.5 rounded-md px-2 py-1.5 text-balance text-sm font-medium text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[active]:bg-background data-[active]:text-foreground data-[active]:shadow-sm"
              >
                {tabIcons[name] ? (
                  <HugeiconsIcon
                    aria-hidden="true"
                    icon={tabIcons[name]}
                    className="size-4 shrink-0"
                    strokeWidth={2}
                  />
                ) : null}
                {name}
              </Tabs.Tab>
            ))}
          </Tabs.List>
          {Object.entries(panels).map(([name, panel]) => (
            <Tabs.Panel key={name} value={name} className="space-y-6">
              {panel}
            </Tabs.Panel>
          ))}
        </Tabs.Root>
      )}
      {error ? (
        <p
          role="alert"
          className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive"
        >
          {error}
        </p>
      ) : null}
    </SettingsPageContainer>
  );
}
