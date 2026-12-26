import { ProviderInteractionMode, RuntimeMode } from "@bigbud/contracts";
import type { ServerProviderModeGroup } from "@bigbud/contracts/server/server.providerModes.ts";
import { memo, useCallback, useMemo, type ReactNode } from "react";
import { EllipsisIcon, ListMusicIcon, ListTodoIcon, MessageSquareShare } from "lucide-react";
import { cn } from "~/lib/utils";
import { Button } from "../../ui/button";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator as MenuDivider,
  MenuTrigger,
} from "../../ui/menu";
import { ComposerModeGroups } from "./ComposerModeGroups";
import {
  applyModeOptionChange,
  displayedModeSelection,
  displayModeGroups,
  displayModeSelection,
  legacyChangeForSelection,
  partitionModeGroups,
} from "./ComposerModeGroups.logic";
import type { ProviderModeSelection } from "@bigbud/contracts/orchestration/orchestration.providerModes.ts";
import type { ComposerProviderModeDraftChange } from "./CompactComposerControlsMenu.types";

export const CompactComposerControlsMenu = memo(function CompactComposerControlsMenu(props: {
  compact?: boolean;
  interactionMode: ProviderInteractionMode;
  planCardOpen: boolean;
  planCardLabel: string;
  runtimeMode: RuntimeMode;
  traitsMenuContent?: ReactNode;
  onOpenOrchestra: () => void;
  onOpenSideChat?: (() => void) | undefined;
  sideChatDisabled?: boolean | undefined;
  onToggleInteractionMode: () => void;
  onTogglePlanCard: () => void;
  onRuntimeModeChange: (mode: RuntimeMode) => void;
  /** Server-published qualified modes; absent retains existing-provider behavior. */
  supportedRuntimeModes?: ReadonlyArray<RuntimeMode>;
  supportedInteractionModes?: ReadonlyArray<ProviderInteractionMode>;
  unsupportedModeReason?: string;
  applyingModes?: boolean | undefined;
  modeGroups?: ReadonlyArray<ServerProviderModeGroup>;
  /** The thread's stored or drafted native selection, shown while it matches the legacy values. */
  providerModeSelection?: ProviderModeSelection | null | undefined;
  /** Holds a selection the legacy values cannot express until the next send (null clears it). */
  onProviderModeSelectionChange?:
    | ((change: ComposerProviderModeDraftChange | null) => void)
    | undefined;
}) {
  const { modeGroups, runtimeMode, interactionMode, onRuntimeModeChange, applyingModes } = props;
  const { providerModeSelection, onProviderModeSelectionChange } = props;
  const onToggleInteractionMode = props.onToggleInteractionMode;
  const partitioned = useMemo(
    () => (modeGroups ? partitionModeGroups(displayModeGroups(modeGroups)) : null),
    [modeGroups],
  );
  const selection = useMemo(
    () =>
      modeGroups
        ? displayedModeSelection(modeGroups, providerModeSelection, runtimeMode, interactionMode)
        : {},
    [modeGroups, providerModeSelection, runtimeMode, interactionMode],
  );
  const shownSelection = useMemo(
    () => displayModeSelection(modeGroups ?? [], selection),
    [modeGroups, selection],
  );
  const handleOptionChange = useCallback(
    (groupId: string, optionId: string) => {
      if (!modeGroups || applyingModes) return;
      const next = applyModeOptionChange(modeGroups, selection, groupId, optionId);
      const change = legacyChangeForSelection(modeGroups, next, { runtimeMode, interactionMode });
      if (!onProviderModeSelectionChange) {
        if (change?.runtimeMode) onRuntimeModeChange(change.runtimeMode);
        if (change?.interactionMode) onToggleInteractionMode();
      }
      onProviderModeSelectionChange?.({
        selection: next,
        runtimeMode: change?.runtimeMode ?? runtimeMode,
        interactionMode: change?.interactionMode ?? interactionMode,
      });
    },
    [
      onProviderModeSelectionChange,
      applyingModes,
      modeGroups,
      selection,
      runtimeMode,
      interactionMode,
      onRuntimeModeChange,
      onToggleInteractionMode,
    ],
  );
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            size="sm"
            variant="ghost"
            className="shrink-0 px-2 text-xs text-muted-foreground/70 hover:text-foreground/80"
            aria-label="More composer controls"
          />
        }
      >
        <EllipsisIcon aria-hidden="true" className="size-4" />
      </MenuTrigger>
      <MenuPopup
        align="start"
        className={cn(
          "[--available-height:50dvh]",
          props.compact &&
            "[&_[data-slot=menu-item]]:text-xs [&_[data-slot=menu-radio-item]]:text-xs sm:[&_[data-slot=menu-item]]:text-xs sm:[&_[data-slot=menu-radio-item]]:text-xs",
        )}
      >
        {props.traitsMenuContent ? (
          <>
            {props.traitsMenuContent}
            <MenuDivider />
          </>
        ) : null}
        {partitioned?.modeGroups.length ? (
          <>
            <ComposerModeGroups
              groups={partitioned.modeGroups}
              selection={shownSelection}
              onOptionChange={handleOptionChange}
            />
            <MenuDivider />
          </>
        ) : null}
        {partitioned ? (
          <ComposerModeGroups
            groups={partitioned.accessGroups}
            selection={shownSelection}
            onOptionChange={handleOptionChange}
          />
        ) : null}
        {props.applyingModes ? (
          <div className="px-2 text-xs text-blue-500">Applying mode…</div>
        ) : null}
        {props.supportedRuntimeModes !== undefined && props.unsupportedModeReason ? (
          <div className="max-w-64 px-2 py-1.5 text-xs text-muted-foreground">
            {props.unsupportedModeReason}
          </div>
        ) : null}
        {partitioned?.accessGroups.length ? <MenuDivider /> : null}
        {props.onOpenSideChat ? (
          <MenuItem disabled={props.sideChatDisabled} onClick={props.onOpenSideChat}>
            <MessageSquareShare className="size-4 shrink-0" />
            Sidecar
          </MenuItem>
        ) : null}
        <MenuItem onClick={props.onOpenOrchestra}>
          <ListMusicIcon className="size-4 shrink-0" />
          Orchestrate
        </MenuItem>
        <MenuDivider />
        <MenuItem onClick={props.onTogglePlanCard}>
          <ListTodoIcon className="size-4 shrink-0" />
          {props.planCardOpen
            ? `Hide ${props.planCardLabel.toLowerCase()}`
            : `Show ${props.planCardLabel.toLowerCase()}`}
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
});
