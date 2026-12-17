import { isolatedRepairModels, isolatedRepairProvider } from "@bigbud/shared/maintenance.models";
import type { ModelSelection, ServerProvider } from "@bigbud/contracts";
import type { ModelOption } from "../chat/provider/ProviderModelPicker.models";

export const MAINTENANCE_REPAIR_PROVIDER = isolatedRepairProvider;

export function getMaintenanceRepairModelOptions(
  providers: ReadonlyArray<ServerProvider>,
): ReadonlyArray<ModelOption> {
  return isolatedRepairModels(providers).map(({ slug, name, group }) => {
    const option: ModelOption = { slug, name };
    if (group !== undefined) option.group = group;
    return option;
  });
}

export function createMaintenanceRepairModelSelection(model: string): ModelSelection {
  return { provider: MAINTENANCE_REPAIR_PROVIDER, model };
}
