import type { ProviderKind } from "@bigbud/contracts";
import { LoaderIcon } from "lucide-react";
import { useContext } from "react";
import { CompactDropdownContext } from "../../ui/compactDropdown";
import {
  MenuItem,
  MenuSeparator as MenuDivider,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
} from "../../ui/menu";
import { cn } from "~/lib/utils";
import { getProviderSnapshot } from "../../../models/provider";
import { ModelList } from "./ProviderModelPicker.modelList";
import { OpenCodeSetupMenuItem } from "./ProviderModelPicker.setup";
import {
  getProviderModelAvailability,
  providerIconClassName,
  providerModelListPopupClassName,
  PROVIDER_ICON_BY_PROVIDER,
  type ModelOption,
  UNAVAILABLE_PROVIDER_OPTIONS,
  type visibleProviderOptionsForPicker,
} from "./ProviderModelPicker.models";
import type { ProviderModelPickerProps } from "./ProviderModelPicker.types";
import { UnavailableProviderMenuItem } from "./ProviderModelPicker.unavailable";
import { CopilotSetupMenuItem } from "./ProviderModelPicker.copilotSetup";

interface ProviderMenuEntriesProps {
  readonly picker: ProviderModelPickerProps;
  readonly visibleProviderOptions: ReturnType<typeof visibleProviderOptionsForPicker>;
  readonly recentOptionsByProvider: Partial<Record<ProviderKind, ModelOption[]>>;
  /** Providers whose model list was opened once; their list stays mounted afterwards. */
  readonly openedModelProviders: ReadonlySet<ProviderKind>;
  readonly onModelProviderOpened: (provider: ProviderKind) => void;
  readonly onRemoteBackend: boolean;
  readonly isLocalWorkspace: boolean;
  readonly isActivatingCliProxy: boolean;
  readonly activateCliProxy: () => void;
  readonly onModelChange: (provider: ProviderKind, value: string) => void;
}

/** The provider view of the picker: one entry per visible provider, then coming-soon ones. */
export function ProviderMenuEntries({
  picker: props,
  visibleProviderOptions,
  recentOptionsByProvider,
  openedModelProviders,
  onModelProviderOpened,
  onRemoteBackend,
  isLocalWorkspace,
  isActivatingCliProxy,
  activateCliProxy,
  onModelChange,
}: ProviderMenuEntriesProps) {
  const compact = useContext(CompactDropdownContext);
  return (
    <>
      {visibleProviderOptions.map((option) => {
        const OptionIcon = PROVIDER_ICON_BY_PROVIDER[option.value];
        const liveProvider = props.providers
          ? getProviderSnapshot(props.providers, option.value)
          : undefined;
        const providerPopupClassName = providerModelListPopupClassName(
          props.modelOptionsByProvider[option.value],
        );
        const availability = getProviderModelAvailability({
          providers: props.providers,
          provider: liveProvider,
          modelCount: props.modelOptionsByProvider[option.value].length,
          workspaceExecutionTargetId: props.workspaceExecutionTargetId,
          onRemoteBackend,
        });
        const {
          loading: isLoadingModels,
          unavailable: isUnavailable,
          unavailableMessage,
        } = availability;
        if (isUnavailable && liveProvider) {
          const unavailableLabel = !liveProvider.enabled
            ? "Disabled"
            : !liveProvider.installed
              ? "Not installed"
              : liveProvider.auth.status === "unauthenticated"
                ? "Login required"
                : "Unavailable";
          if (option.value === "copilot")
            return (
              <CopilotSetupMenuItem
                key={option.value}
                className={props.menuItemClassName}
                missing={!liveProvider.installed}
                fallback={
                  <UnavailableProviderMenuItem
                    className={props.menuItemClassName}
                    provider={option.value}
                    label={option.label}
                    message={unavailableMessage ?? liveProvider.message ?? unavailableLabel}
                  />
                }
              />
            );
          const canActivateCliProxy =
            option.value === "cliProxy" &&
            liveProvider.enabled &&
            liveProvider.installed &&
            props.modelOptionsByProvider[option.value].length === 0;
          if (canActivateCliProxy) {
            return (
              <MenuItem
                key={option.value}
                className={props.menuItemClassName}
                disabled={isActivatingCliProxy}
                title={liveProvider.message ?? "Start CLIProxyAPI"}
                onClick={() => void activateCliProxy()}
              >
                <OptionIcon
                  aria-hidden="true"
                  className={cn(
                    "size-4 shrink-0 opacity-80",
                    providerIconClassName(option.value, "text-muted-foreground/70"),
                  )}
                />
                <span>{option.label}</span>
                <span className="ms-auto inline-flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground/80 uppercase tracking-[0.08em]">
                  {isActivatingCliProxy ? <LoaderIcon className="size-3 animate-spin" /> : null}
                  {isActivatingCliProxy ? "Starting" : "Start / retry"}
                </span>
              </MenuItem>
            );
          }
          if (option.value === "opencodeV2" && isLocalWorkspace) {
            return (
              <OpenCodeSetupMenuItem
                key={option.value}
                className={props.menuItemClassName}
                message={unavailableMessage}
              />
            );
          }
          return (
            <UnavailableProviderMenuItem
              key={option.value}
              className={props.menuItemClassName}
              provider={option.value}
              label={option.label}
              message={unavailableMessage ?? liveProvider.message ?? unavailableLabel}
            />
          );
        }
        return (
          <MenuSub
            key={option.value}
            onOpenChange={(open) => {
              if (!open) return;
              onModelProviderOpened(option.value);
            }}
          >
            <MenuSubTrigger
              className={props.menuItemClassName}
              data-current={compact && props.provider === option.value ? "" : undefined}
            >
              <OptionIcon
                aria-hidden="true"
                className={cn(
                  "size-4 shrink-0",
                  providerIconClassName(option.value, "text-muted-foreground/70"),
                )}
              />
              {option.label}
            </MenuSubTrigger>
            <MenuSubPopup
              className={cn(
                "!p-0 overflow-hidden",
                providerPopupClassName,
                props.subPopupClassName,
              )}
              sideOffset={4}
            >
              {openedModelProviders.has(option.value) ? (
                <ModelList
                  allowOpenCodeSetup={isLocalWorkspace}
                  groupLabelClassName={props.modelListGroupLabelClassName}
                  itemClassName={props.modelListItemClassName}
                  itemLabelClassName={props.modelListItemLabelClassName}
                  provider={option.value}
                  searchbarClassName={props.modelListSearchbarClassName}
                  selectedValue={props.provider === option.value ? props.model : ""}
                  options={props.modelOptionsByProvider[option.value]}
                  recentOptions={recentOptionsByProvider[option.value]}
                  loading={isLoadingModels}
                  unavailableMessage={unavailableMessage}
                  onSelect={(value) => {
                    onModelChange(option.value, value);
                  }}
                />
              ) : null}
            </MenuSubPopup>
          </MenuSub>
        );
      })}
      {UNAVAILABLE_PROVIDER_OPTIONS.length > 0 && <MenuDivider />}
      {UNAVAILABLE_PROVIDER_OPTIONS.map((option) => {
        const OptionIcon = PROVIDER_ICON_BY_PROVIDER[option.value];
        return (
          <MenuItem key={option.value} className={props.menuItemClassName} disabled>
            <OptionIcon
              aria-hidden="true"
              className="size-4 shrink-0 text-muted-foreground/85 opacity-80"
            />
            <span>{option.label}</span>
            <span className="ms-auto text-[11px] text-muted-foreground/80 uppercase tracking-[0.08em]">
              Coming soon
            </span>
          </MenuItem>
        );
      })}
    </>
  );
}
