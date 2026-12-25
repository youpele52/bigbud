import type { ModelSelection, ProviderKind, ProviderModelOptions } from "@bigbud/contracts";
import { createModelSelection } from "../../models/provider/selection-helpers.models";
import {
  formatSlugAsDisplayName,
  modelOptionValue,
} from "../chat/provider/ProviderModelPicker.models";

type ModelLabelOption = { slug: string; name: string; subProviderID?: string | undefined };

/** Picker identity includes the native account, not merely its potentially repeated model ID. */
export function selectTextGenerationModel(
  provider: ProviderKind,
  model: string,
  subProviderID?: string,
): ModelSelection {
  return { ...createModelSelection(provider, model), ...(subProviderID ? { subProviderID } : {}) };
}

/** Editing traits must never discard or reinterpret the selected native account. */
export function updateTextGenerationModelOptions(
  selection: ModelSelection,
  options: ProviderModelOptions[ProviderKind] | undefined,
): ModelSelection {
  return {
    ...createModelSelection(selection.provider, selection.model, options),
    ...("subProviderID" in selection && selection.subProviderID
      ? { subProviderID: selection.subProviderID }
      : {}),
  };
}

/** Resolves a selection's display name the same way the model picker labels its trigger. */
export function textGenerationModelLabel(
  selection: ModelSelection,
  options: ReadonlyArray<ModelLabelOption>,
): string {
  const value = modelOptionValue({
    slug: selection.model,
    subProviderID: "subProviderID" in selection ? selection.subProviderID : undefined,
  });
  return (
    options.find((option) => modelOptionValue(option) === value)?.name ??
    options.find((option) => option.slug === selection.model)?.name ??
    formatSlugAsDisplayName(selection.model)
  );
}

/** Names what "Automatic" currently resolves to, without ever writing a model setting. */
export function automaticTextGenerationLabel(modelLabel: string | null | undefined): string {
  if (modelLabel === undefined) return "Automatic";
  return `Automatic · ${modelLabel ?? "none yet"}`;
}
