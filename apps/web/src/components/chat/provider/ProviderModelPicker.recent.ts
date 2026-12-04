import type { ProviderKind } from "@bigbud/contracts";
import { useMemo } from "react";
import { useRecentlyUsedModels } from "../../../hooks/useRecentlyUsedModels";
import { MAX_RECENT_MODELS_PER_PROVIDER } from "../../../models/recentlyUsedModels";
import {
  modelOptionValue,
  providerSupportsSubProviderID,
  type ModelOption,
} from "./ProviderModelPicker.models";

/**
 * The recently used models of each visible provider that are still offered, newest first and
 * de-duplicated, or nothing when the picker does not show recent models.
 */
export function useRecentOptionsByProvider(
  enableRecentlyUsed: boolean | undefined,
  modelOptionsByProvider: Record<ProviderKind, ReadonlyArray<ModelOption>>,
  visibleProviderOptions: ReadonlyArray<{ readonly value: ProviderKind }>,
): Partial<Record<ProviderKind, ModelOption[]>> {
  const allRecentUsages = useRecentlyUsedModels();
  return useMemo(() => {
    if (!enableRecentlyUsed || allRecentUsages.length === 0) return {};
    const result: Partial<Record<ProviderKind, ModelOption[]>> = {};
    for (const opt of visibleProviderOptions) {
      const providerOptions = modelOptionsByProvider[opt.value];
      if (!providerOptions || providerOptions.length === 0) continue;
      const recent = allRecentUsages
        .filter((u) => u.provider === opt.value)
        .toSorted((a, b) => b.lastUsedAt.localeCompare(a.lastUsedAt))
        .slice(0, MAX_RECENT_MODELS_PER_PROVIDER);
      const supportsSubProvider = providerSupportsSubProviderID(opt.value);
      const matched = recent
        .map((u) =>
          providerOptions.find((o) => {
            if (o.slug !== u.model) return false;
            // For providers without sub-providers, match by slug only.
            // This prevents duplicates when the server sends models with
            // a subProviderID that the user-facing selection ignores.
            if (!supportsSubProvider) return true;
            return (o.subProviderID ?? undefined) === (u.subProviderID ?? undefined);
          }),
        )
        .filter((o): o is ModelOption => o !== undefined);
      const uniqueMatched = matched.filter(
        (o, i, arr) =>
          arr.findIndex((other) => modelOptionValue(other) === modelOptionValue(o)) === i,
      );
      if (uniqueMatched.length > 0) result[opt.value] = uniqueMatched;
    }
    return result;
  }, [allRecentUsages, enableRecentlyUsed, modelOptionsByProvider, visibleProviderOptions]);
}
