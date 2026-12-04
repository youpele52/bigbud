import type { ExecutionTargetId, ProviderKind, ServerProvider } from "@bigbud/contracts";
import type { VariantProps } from "class-variance-authority";

import type { buttonVariants } from "../../ui/button";
import type { ModelOption } from "./ProviderModelPicker.models";

export interface ProviderModelPickerProps {
  provider: ProviderKind;
  model: string;
  lockedProvider: ProviderKind | null;
  providers?: ReadonlyArray<ServerProvider>;
  allowedProviders?: ReadonlyArray<ProviderKind>;
  workspaceExecutionTargetId?: ExecutionTargetId | null | undefined;
  modelOptionsByProvider: Record<ProviderKind, ReadonlyArray<ModelOption>>;
  activeProviderIconClassName?: string;
  compact?: boolean;
  disabled?: boolean;
  /**
   * Set while a started session's model is pinned: the picker stays visible with the
   * active model, cannot open or change, and exposes this explanation accessibly.
   */
  modelSelectionLockedReason?: string | undefined;
  enableRecentlyUsed?: boolean;
  triggerVariant?: VariantProps<typeof buttonVariants>["variant"];
  triggerClassName?: string;
  triggerLabel?: string | undefined;
  menuItemClassName?: string;
  popupClassName?: string;
  subPopupClassName?: string;
  modelListSearchbarClassName?: string;
  modelListGroupLabelClassName?: string;
  modelListItemClassName?: string;
  modelListItemLabelClassName?: string;
  onProviderModelChange: (
    provider: ProviderKind,
    model: string,
    subProviderID?: string | undefined,
  ) => void;
  /** Called when the user unlocks the provider and returns to provider selection. */
  onProviderUnlock?: () => void;
}
