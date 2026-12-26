import type { ProviderKind } from "@bigbud/contracts";
import type { ServerProviderModeGroup } from "@bigbud/contracts/server/server.providerModes.ts";
import {
  defaultEntriesFromSelection,
  deriveProviderModes,
  RUNTIME_MODE_RANK,
  effectiveDefaultSelection,
  selectionFromDefaultEntries,
} from "@bigbud/shared/providerModes";

import { updateServerSettings, useSettings } from "../../hooks/useSettings";
import { useServerProviders } from "../../rpc/serverState";
import {
  applyModeOptionChange,
  displayModeGroups,
  displayModeSelection,
} from "../chat/common/ComposerModeGroups.logic";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

const USE_BIGBUD_DEFAULT = "__bigbud-default__";

/**
 * Per-provider default access for new threads (settled decision 7). Only access-carrying
 * groups are offered; "Use bigbud default" clears the saved override. Changing access in
 * a chat never writes here.
 */
export function ProviderDefaultAccessSettings(props: { provider: ProviderKind }) {
  const groups = useServerProviders().find(
    (status) => status.provider === props.provider,
  )?.modeGroups;
  const defaultAccess = useSettings((settings) => settings.defaultAgentAccess);
  const overrideEntries = useSettings(
    (settings) => settings.providerModeDefaults[props.provider] ?? null,
  );
  const accessGroups = displayModeGroups((groups ?? []).filter((group) => group.carriesAccess));
  if (!groups || accessGroups.length === 0) return null;

  const override = selectionFromDefaultEntries(overrideEntries);
  const nativeDefault = props.provider === "ohMyPi";
  const resolved = effectiveDefaultSelection({
    provider: props.provider,
    groups,
    defaultAccess,
    override,
  });
  const exceedsDefault =
    !nativeDefault &&
    resolved &&
    RUNTIME_MODE_RANK[deriveProviderModes(groups, resolved.selection).runtimeMode] >
      RUNTIME_MODE_RANK[defaultAccess];
  const hasOverride = override !== undefined && resolved?.overrideIgnored !== true;

  const save = (group: ServerProviderModeGroup, value: string) => {
    if (value === USE_BIGBUD_DEFAULT || (nativeDefault && value === "native")) {
      updateServerSettings({ providerModeDefaults: { [props.provider]: null } });
      return;
    }
    const current = resolved?.selection ?? {};
    const next = applyModeOptionChange(groups, current, group.id, value);
    updateServerSettings({
      providerModeDefaults: { [props.provider]: [...defaultEntriesFromSelection(next)] },
    });
  };

  const shown = displayModeSelection(groups, resolved?.selection ?? {});

  return (
    <div className="border-t border-border/60 px-4 py-3 sm:px-5">
      <span className="text-xs font-medium text-foreground">Default permissions for new chats</span>
      <div className="mt-1.5 space-y-2">
        {accessGroups.map((group) => {
          const selectedId = shown[group.id]?.option;
          // A separate Mode list shares its stored entry with Permissions: resetting it
          // would also drop the saved permission, so only Permissions offers the reset.
          const offersReset = groups.some((published) => published.id === group.id);
          const showsOwnValue = hasOverride || !offersReset;
          const selectedLabel =
            group.options.find((option) => option.id === selectedId)?.label ?? selectedId;
          return (
            <div key={group.id}>
              {accessGroups.length > 1 ? (
                <span className="mb-1 block text-xs text-muted-foreground">{group.label}</span>
              ) : null}
              <Select
                value={showsOwnValue ? (selectedId ?? USE_BIGBUD_DEFAULT) : USE_BIGBUD_DEFAULT}
                onValueChange={(value) => {
                  if (typeof value === "string") save(group, value);
                }}
              >
                <SelectTrigger
                  variant="muted-outline"
                  className="w-full sm:w-64"
                  aria-label={`${group.label} default for new chats`}
                >
                  <SelectValue>
                    {showsOwnValue || nativeDefault
                      ? selectedLabel
                      : `Use bigbud default (${selectedLabel ?? "—"})`}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup align="start" alignItemWithTrigger={false}>
                  {offersReset ? (
                    <SelectItem hideIndicator value={USE_BIGBUD_DEFAULT}>
                      {nativeDefault ? "Provider default" : "Use bigbud default"}
                    </SelectItem>
                  ) : null}
                  {group.options
                    .filter((option) => !nativeDefault || option.id !== "native")
                    .map((option) => (
                      <SelectItem
                        hideIndicator
                        key={option.id}
                        value={option.id}
                        disabled={option.available === false}
                      >
                        {option.label}
                      </SelectItem>
                    ))}
                </SelectPopup>
              </Select>
            </div>
          );
        })}
      </div>
      <span
        className={
          resolved?.overrideIgnored || (exceedsDefault && !hasOverride)
            ? "mt-1 block text-xs text-amber-600 dark:text-amber-400"
            : "mt-1 block text-xs text-muted-foreground"
        }
      >
        {nativeDefault
          ? resolved?.overrideIgnored
            ? "The saved choice is unavailable. The oh-my-pi configuration applies instead."
            : "Provider default uses the oh-my-pi configuration, which can allow full access."
          : resolved?.overrideIgnored
            ? "The saved choice is no longer offered by this provider, so the bigbud default applies."
            : exceedsDefault && !hasOverride
              ? "This provider’s lowest available access level allows more than your bigbud default."
              : resolved?.matchesDefault === false
                ? "This provider can't run the bigbud default, so it starts at the closest level that allows less."
                : "Changing permissions in a chat only affects that chat."}
      </span>
    </div>
  );
}
