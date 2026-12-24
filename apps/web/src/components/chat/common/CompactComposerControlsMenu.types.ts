import type {
  ProviderInteractionMode,
  RuntimeMode,
} from "@bigbud/contracts/orchestration/orchestration.provider.ts";
import type { ProviderModeSelection } from "@bigbud/contracts/orchestration/orchestration.providerModes.ts";

/** A native selection the composer holds, with the legacy values it derives. */
export interface ComposerProviderModeDraftChange {
  readonly selection: ProviderModeSelection;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
}
