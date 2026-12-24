import {
  isLocalExecutionTargetId,
  type ProviderKind,
  type ServerProvider,
} from "@bigbud/contracts";
import type { Icon } from "../../Icons";
import {
  PROVIDER_DESCRIPTORS,
  PROVIDER_OPTIONS,
  providerSupportsSubProviderID as descriptorSupportsSubProviderID,
  type ProviderPickerKind,
  getProviderDescriptor,
} from "./providerDescriptors";
import { getVisibleComposerProviders } from "../../../models/provider/composerVisibility.models";

export function isAvailableProviderOption(option: (typeof PROVIDER_OPTIONS)[number]): option is {
  value: ProviderKind;
  label: string;
  available: true;
} {
  return option.available;
}

export const PROVIDER_ICON_BY_PROVIDER = Object.fromEntries(
  PROVIDER_DESCRIPTORS.map((descriptor) => [descriptor.provider, descriptor.icon]),
) as Record<ProviderPickerKind, Icon>;

export const AVAILABLE_PROVIDER_OPTIONS = PROVIDER_OPTIONS.filter(isAvailableProviderOption);
export const UNAVAILABLE_PROVIDER_OPTIONS = PROVIDER_OPTIONS.filter((option) => !option.available);
/** Visibility is independent of readiness; unavailable providers explain their status. */
export function developmentProviderOptions(_providers: ReadonlyArray<ServerProvider> | undefined) {
  return AVAILABLE_PROVIDER_OPTIONS;
}

/** Capability-limited pickers must not offer interactive-only or partial-operation providers. */
export function visibleProviderOptionsForPicker(
  providers: ReadonlyArray<ServerProvider> | undefined,
  hidden: ReadonlyArray<ProviderKind>,
  allowed?: ReadonlyArray<ProviderKind>,
) {
  const visible = getVisibleComposerProviders(hidden);
  return developmentProviderOptions(providers).filter(
    (option) =>
      visible.includes(option.value) &&
      (!allowed || allowed.includes(option.value)) &&
      getProviderDescriptor(option.value).isVisible(providers),
  );
}
export type { ProviderPickerKind } from "./providerDescriptors";

const LARGE_PROVIDER_MODEL_COUNT_THRESHOLD = 10;
const LARGE_PROVIDER_MODEL_LIST_MIN_WIDTH_CLASS = "min-w-[40ch]";

export function providerModelListPopupClassName(
  options: ReadonlyArray<ModelOption>,
): string | undefined {
  return options.length > LARGE_PROVIDER_MODEL_COUNT_THRESHOLD
    ? LARGE_PROVIDER_MODEL_LIST_MIN_WIDTH_CLASS
    : undefined;
}

export function getProviderModelAvailability(input: {
  providers: ReadonlyArray<ServerProvider> | undefined;
  provider: ServerProvider | undefined;
  modelCount: number;
  workspaceExecutionTargetId?: string | null | undefined;
  /** Bound remote-backend window: providers run on the server, so reasons name it. */
  onRemoteBackend?: boolean | undefined;
}) {
  const where = input.onRemoteBackend ? " on this server" : "";
  const loading =
    input.modelCount === 0 &&
    (input.providers === undefined ||
      input.provider === undefined ||
      (input.provider.provider === "opencodeV2" && input.provider.initialProbeComplete === false));
  const unavailableMessage =
    input.provider &&
    (!input.provider.enabled
      ? "Provider is disabled"
      : !input.provider.installed
        ? input.provider.provider === "opencodeV2"
          ? (input.provider.message ?? "Configure OpenCode v2 in Providers settings")
          : `Provider is not installed${where}`
        : input.provider.auth.status === "unauthenticated"
          ? `Provider login required${where}`
          : input.provider.status === "error" || input.provider.status === "warning"
            ? (input.provider.message ?? "Provider unavailable")
            : undefined);
  // Missing capability metadata is treated optimistically for compatibility with
  // older snapshots; only an explicit false disables a provider.
  const unsupportedRemoteWorkspace =
    input.provider?.supportsLocalRuntimeRemoteWorkspace === false &&
    !isLocalExecutionTargetId(input.workspaceExecutionTargetId);
  const unavailable =
    input.provider !== undefined &&
    (unsupportedRemoteWorkspace ||
      !input.provider.enabled ||
      ((!input.provider.installed ||
        input.provider.auth.status === "unauthenticated" ||
        input.provider.status === "error") &&
        !(input.provider.provider === "opencodeV2" && input.modelCount > 0)) ||
      (input.provider.status === "warning" && input.modelCount === 0));

  return {
    loading,
    unavailable,
    unavailableMessage: unsupportedRemoteWorkspace
      ? "Provider cannot run on this computer for a remote workspace"
      : unavailableMessage,
  };
}

// exactOptionalPropertyTypes: group/subProviderID must be `string | undefined` so callers can
// safely pass through server model mappings unchanged.
export type ModelOption = {
  slug: string;
  name: string;
  group?: string | undefined;
  subProviderID?: string | undefined;
  availability?: "available" | "requires-setup" | undefined;
  /** Contributor catalog models may use sent content for training; always disclosed, never silent. */
  contributorTraining?: boolean | undefined;
};

/**
 * Converts a model slug like "gemini-3-flash-preview" to a human-readable name "Gemini 3 Flash Preview".
 * Used as a fallback when model options aren't loaded yet.
 */
export function formatSlugAsDisplayName(slug: string): string {
  return slug
    .split("-")
    .map((word) => {
      if (/^\d+(\.\d+)*$/.test(word)) return word;
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(" ");
}

export function providerIconClassName(
  _provider: ProviderKind | ProviderPickerKind,
  fallbackClassName: string,
): string {
  return fallbackClassName;
}

export function modelOptionValue(option: Pick<ModelOption, "slug" | "subProviderID">): string {
  return option.subProviderID ? `${option.slug}::${option.subProviderID}` : option.slug;
}

export function providerSupportsSubProviderID(provider: ProviderKind): boolean {
  return descriptorSupportsSubProviderID(provider);
}

export function visibleModelOptionsForPicker(
  provider: ProviderKind,
  options: ReadonlyArray<ModelOption>,
  recentOptions: ReadonlyArray<ModelOption> | undefined,
  query: string,
): ReadonlyArray<ModelOption> {
  if (provider === "opencodeV2")
    return options.toSorted(
      (a, b) => Number(b.availability === "available") - Number(a.availability === "available"),
    );
  if (query.trim() || !recentOptions?.length) {
    return options;
  }
  if (providerSupportsSubProviderID(provider)) {
    // A sub-provider only distinguishes models when the same slug repeats
    // across sub-providers (e.g. OpenCode). A single-sub-provider catalog
    // (Muse's constant "meta") identifies models by slug alone, so a recent
    // entry repeated in the main list is a duplicate, not another choice.
    const slugs = options.map((option) => option.slug);
    if (new Set(slugs).size !== slugs.length) return options;
  }

  const recentValues = new Set(recentOptions.map(modelOptionValue));
  return options.filter((option) => !recentValues.has(modelOptionValue(option)));
}

type GroupedSection =
  | { kind: "named"; group: string; models: ModelOption[] }
  | { kind: "ungrouped"; models: ModelOption[] };

export function groupModelOptions(options: ReadonlyArray<ModelOption>): GroupedSection[] {
  const namedMap = new Map<string, ModelOption[]>();
  const ungrouped: ModelOption[] = [];
  for (const option of options) {
    if (option.group) {
      if (!namedMap.has(option.group)) namedMap.set(option.group, []);
      namedMap.get(option.group)?.push(option);
      continue;
    }
    ungrouped.push(option);
  }

  const named: GroupedSection[] = [...namedMap.entries()]
    .toSorted(
      ([a, modelsA], [b, modelsB]) =>
        Number(modelsB.some((model) => model.availability === "available")) -
          Number(modelsA.some((model) => model.availability === "available")) || a.localeCompare(b),
    )
    .map(([group, models]) => ({ kind: "named" as const, group, models }));
  if (ungrouped.length > 0) {
    named.push({ kind: "ungrouped" as const, models: ungrouped });
  }
  return named;
}
