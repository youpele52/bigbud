import { isLocalExecutionTargetId, type ProviderKind } from "@bigbud/contracts";
import { resolveSelectableModel } from "@bigbud/shared/model";
import { memo, useCallback, useId, useMemo, useState } from "react";
import { ChevronDownIcon, LockIcon } from "lucide-react";
import { Button } from "../../ui/button";
import { Menu, MenuPopup, MenuTrigger } from "../../ui/menu";
import { cn } from "~/lib/utils";
import { getProviderSnapshot } from "../../../models/provider";
import { ModelList } from "./ProviderModelPicker.modelList";
import {
  formatSlugAsDisplayName,
  modelOptionValue,
  providerIconClassName,
  providerModelListPopupClassName,
  PROVIDER_ICON_BY_PROVIDER,
  getProviderModelAvailability,
} from "./ProviderModelPicker.models";
import { useCliProxyActivation } from "../../../hooks/useCliProxyActivation";
import { useSettings } from "../../../hooks/useSettings";
import { getVisibleComposerProviders } from "../../../models/provider/composerVisibility.models";
import type { ProviderModelPickerProps } from "./ProviderModelPicker.types";
import { visibleProviderOptionsForPicker } from "./ProviderModelPicker.models";
import { ProviderMenuEntries } from "./ProviderModelPicker.providerMenu";
import { useRecentOptionsByProvider } from "./ProviderModelPicker.recent";
import { ensureCopilotRuntimeForChat } from "./copilotRuntime.guard";
import { useOpenCopilotSettings } from "./copilotRuntime.settingsNavigation";
import { isBoundBackendWindow } from "../../../rpc/backendScope.state";

export { visibleModelOptionsForPicker } from "./ProviderModelPicker.models";
export { AVAILABLE_PROVIDER_OPTIONS } from "./ProviderModelPicker.models";
export const ProviderModelPicker = memo(function ProviderModelPicker(
  props: ProviderModelPickerProps,
) {
  const hiddenComposerProviders = useSettings((settings) => settings.hiddenComposerProviders);
  const visibleProviderOptions = useMemo(
    () =>
      visibleProviderOptionsForPicker(
        props.providers,
        hiddenComposerProviders,
        props.allowedProviders,
      ),
    [hiddenComposerProviders, props.providers, props.allowedProviders],
  );
  const noComposerProviders = getVisibleComposerProviders(hiddenComposerProviders).length === 0;
  const recentOptionsByProvider = useRecentOptionsByProvider(
    props.enableRecentlyUsed,
    props.modelOptionsByProvider,
    visibleProviderOptions,
  );
  const { activateCliProxy, isActivatingCliProxy } = useCliProxyActivation();
  const openCopilotSettings = useOpenCopilotSettings();
  const lockedReasonId = useId();
  const lockedReason = props.modelSelectionLockedReason;
  const interactionDisabled = props.disabled === true || lockedReason !== undefined;
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [openedModelProviders, setOpenedModelProviders] = useState<ReadonlySet<ProviderKind>>(
    () => new Set(),
  );
  const markModelProviderOpened = useCallback((provider: ProviderKind) => {
    setOpenedModelProviders((current) => {
      if (current.has(provider)) return current;
      const next = new Set(current);
      next.add(provider);
      return next;
    });
  }, []);
  const [view, setView] = useState<"provider" | "model">(
    props.lockedProvider !== null ? "model" : "provider",
  );
  const activeProvider = props.lockedProvider ?? props.provider;
  const onRemoteBackend = isBoundBackendWindow();
  const isLocalWorkspace = isLocalExecutionTargetId(props.workspaceExecutionTargetId);
  const activeProviderSnapshot = props.providers
    ? getProviderSnapshot(props.providers, activeProvider)
    : undefined;
  const selectedProviderOptions = props.modelOptionsByProvider[activeProvider];
  const activeAvailability = getProviderModelAvailability({
    providers: props.providers,
    provider: activeProviderSnapshot,
    modelCount: selectedProviderOptions.length,
    workspaceExecutionTargetId: props.workspaceExecutionTargetId,
    onRemoteBackend,
  });
  const selectedProviderPopupClassName = providerModelListPopupClassName(selectedProviderOptions);
  const selectedProviderValue = props.provider === activeProvider ? props.model : "";
  // Extract slug from model value (strip ::subProviderID suffix if present)
  const modelSlug = props.model.includes("::")
    ? (props.model.split("::")[0] ?? props.model)
    : props.model;
  const selectedModelLabel =
    selectedProviderOptions.find((option) => modelOptionValue(option) === selectedProviderValue)
      ?.name ??
    selectedProviderOptions.find((option) => option.slug === modelSlug)?.name ??
    // Fallback: format slug as readable name when options aren't loaded
    formatSlugAsDisplayName(modelSlug);
  const ProviderIcon = PROVIDER_ICON_BY_PROVIDER[activeProvider];

  const handleModelChange = async (provider: ProviderKind, value: string) => {
    if (interactionDisabled) return;
    if (!value) return;
    if (
      provider === "copilot" &&
      !(await ensureCopilotRuntimeForChat(undefined, openCopilotSettings))
    )
      return;
    const matchedOption = props.modelOptionsByProvider[provider].find(
      (option) => modelOptionValue(option) === value,
    );
    if (matchedOption) {
      props.onProviderModelChange(provider, matchedOption.slug, matchedOption.subProviderID);
      setIsMenuOpen(false);
      return;
    }
    const resolvedModel = resolveSelectableModel(
      provider,
      value,
      props.modelOptionsByProvider[provider],
    );
    if (!resolvedModel) return;
    props.onProviderModelChange(provider, resolvedModel);
    setIsMenuOpen(false);
  };

  const triggerLabel = props.triggerLabel ?? selectedModelLabel;
  const picker = (
    <Menu
      open={isMenuOpen}
      onOpenChange={(open) => {
        if (interactionDisabled) {
          setIsMenuOpen(false);
          return;
        }
        if (open) {
          setView(props.lockedProvider !== null ? "model" : "provider");
        }
        setIsMenuOpen(open);
      }}
    >
      <MenuTrigger
        render={
          <Button
            size="sm"
            variant={props.triggerVariant ?? "ghost"}
            data-chat-provider-model-picker="true"
            className={cn(
              "min-w-0 justify-start overflow-hidden whitespace-nowrap px-2 text-muted-foreground/70 hover:text-foreground/80 [&_svg]:mx-0",
              props.compact ? "max-w-42 shrink-0" : "max-w-48 shrink sm:max-w-56 sm:px-3",
              props.triggerClassName,
            )}
            disabled={interactionDisabled || noComposerProviders}
            title={noComposerProviders ? "No composer providers are visible" : lockedReason}
            {...(lockedReason !== undefined
              ? { "aria-describedby": lockedReasonId, "data-model-selection-locked": "true" }
              : {})}
          />
        }
      >
        <span
          className={cn(
            "flex min-w-0 w-full box-border items-center gap-2 overflow-hidden text-xs",
            props.compact ? "max-w-36 sm:pl-1" : undefined,
          )}
        >
          <ProviderIcon
            aria-hidden="true"
            className={cn(
              "size-4 shrink-0",
              providerIconClassName(activeProvider, "text-muted-foreground/70"),
              props.activeProviderIconClassName,
              props.triggerLabel && "hidden",
            )}
          />
          <span className="min-w-0 flex-1 truncate">
            {noComposerProviders ? "No composer providers" : triggerLabel}
          </span>
          {lockedReason !== undefined ? (
            <LockIcon aria-hidden="true" className="size-3 shrink-0 opacity-60" />
          ) : (
            <ChevronDownIcon aria-hidden="true" className="size-3 shrink-0 opacity-60" />
          )}
        </span>
      </MenuTrigger>
      <MenuPopup align="start" className={cn(selectedProviderPopupClassName, props.popupClassName)}>
        {props.lockedProvider !== null && view === "model" ? (
          <ModelList
            allowOpenCodeSetup={isLocalWorkspace}
            groupLabelClassName={props.modelListGroupLabelClassName}
            itemClassName={props.modelListItemClassName}
            itemLabelClassName={props.modelListItemLabelClassName}
            provider={props.lockedProvider}
            searchbarClassName={props.modelListSearchbarClassName}
            selectedValue={selectedProviderValue}
            options={props.modelOptionsByProvider[props.lockedProvider]}
            recentOptions={recentOptionsByProvider[props.lockedProvider]}
            loading={activeAvailability.loading}
            unavailableMessage={activeAvailability.unavailableMessage}
            {...(props.lockedProvider === "cliProxy" &&
            activeProviderSnapshot?.enabled &&
            activeProviderSnapshot.installed &&
            props.modelOptionsByProvider[props.lockedProvider].length === 0
              ? {
                  activationAction: {
                    busy: isActivatingCliProxy,
                    onClick: () => void activateCliProxy(),
                  },
                }
              : {})}
            onSelect={(value) => handleModelChange(props.lockedProvider!, value)}
            {...(props.onProviderUnlock
              ? {
                  onBack: () => {
                    setView("provider");
                    props.onProviderUnlock?.();
                  },
                }
              : {})}
          />
        ) : (
          <ProviderMenuEntries
            picker={props}
            visibleProviderOptions={visibleProviderOptions}
            recentOptionsByProvider={recentOptionsByProvider}
            openedModelProviders={openedModelProviders}
            onModelProviderOpened={markModelProviderOpened}
            onRemoteBackend={onRemoteBackend}
            isLocalWorkspace={isLocalWorkspace}
            isActivatingCliProxy={isActivatingCliProxy}
            activateCliProxy={() => void activateCliProxy()}
            onModelChange={(provider, value) => {
              handleModelChange(provider, value);
            }}
          />
        )}
      </MenuPopup>
    </Menu>
  );
  // A disabled trigger ignores pointer events, so hover help lives on a wrapper.
  return lockedReason !== undefined ? (
    <span title={lockedReason} className="inline-flex min-w-0 shrink-0">
      {picker}
      <span id={lockedReasonId} className="sr-only">
        {lockedReason}
      </span>
    </span>
  ) : (
    picker
  );
});
