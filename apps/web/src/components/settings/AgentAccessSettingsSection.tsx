import { DEFAULT_RUNTIME_MODE, type RuntimeMode } from "@bigbud/contracts";
import { ShieldCheckIcon } from "lucide-react";

import { updateServerSettings, useSettings } from "../../hooks/useSettings";
import { AGENT_ACCESS_OPTIONS } from "../agent-access/AgentAccessLevelChoice";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingResetButton, SettingsRow, SettingsSection } from "./settingsLayout";

const isRuntimeMode = (value: unknown): value is RuntimeMode =>
  AGENT_ACCESS_OPTIONS.some((option) => option.value === value);

/** The bigbud-wide agent access default chosen at first launch (settled decision 7). */
export function AgentAccessSettingsSection() {
  const defaultAgentAccess = useSettings((settings) => settings.defaultAgentAccess);
  return (
    <SettingsSection title="Agent Access" icon={<ShieldCheckIcon className="size-3" />}>
      <SettingsRow
        title="Default agent access"
        description="Where every AI provider starts for new chats. Each provider uses its own equivalent; set a different default per provider in Settings → Providers, or change it for a single chat from the composer."
        searchTerms={["permission", "supervised", "full access", "auto-accept"]}
        resetAction={
          defaultAgentAccess !== DEFAULT_RUNTIME_MODE ? (
            <SettingResetButton
              label="default agent access"
              onClick={() => updateServerSettings({ defaultAgentAccess: DEFAULT_RUNTIME_MODE })}
            />
          ) : null
        }
        control={
          <Select
            value={defaultAgentAccess}
            onValueChange={(value) => {
              if (isRuntimeMode(value)) updateServerSettings({ defaultAgentAccess: value });
            }}
          >
            <SelectTrigger
              variant="muted-outline"
              className="w-full sm:w-56"
              aria-label="Default agent access"
            >
              <SelectValue>
                {AGENT_ACCESS_OPTIONS.find((option) => option.value === defaultAgentAccess)?.label}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {AGENT_ACCESS_OPTIONS.map((option) => (
                <SelectItem hideIndicator key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
    </SettingsSection>
  );
}
