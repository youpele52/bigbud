import type {
  AntigravityModelOptions,
  ClaudeModelOptions,
  CopilotModelOptions,
  CodexModelOptions,
  CursorModelOptions,
  DevinModelOptions,
  OpencodeModelOptions,
  PiModelOptions,
  ProviderKind,
  ProviderModelOptions,
} from "@bigbud/contracts";

import { trimOrNull } from "./model.strings";

type ProviderOptions = ProviderModelOptions[ProviderKind];

/** ACP providers whose effort is stored as `reasoning` but may arrive as legacy `reasoningEffort`. */
export function usesAcpReasoningOption(
  provider: ProviderKind,
): provider is "cursor" | "devin" | "antigravity" {
  return provider === "cursor" || provider === "devin" || provider === "antigravity";
}

export type ProviderEffortField =
  | "reasoningEffort"
  | "effort"
  | "reasoning"
  | "thinkingLevel"
  | "variant";

export function getProviderEffortField(provider: ProviderKind): ProviderEffortField | null {
  switch (provider) {
    case "opencodeV2":
      return "variant";
    case "codex":
    case "copilot":
    case "opencode":
    case "muse":
      return "reasoningEffort";
    case "claudeAgent":
    case "cliProxy":
      return "effort";
    case "cursor":
    case "devin":
    case "antigravity":
      return "reasoning";
    case "ohMyPi":
    case "pi":
      return "thinkingLevel";
  }
}

export function getRawProviderEffort(
  provider: ProviderKind,
  modelOptions: ProviderOptions | null | undefined,
): string | null {
  if (!modelOptions) return null;
  const field = getProviderEffortField(provider);
  if (field === null) return null;
  if (usesAcpReasoningOption(provider)) {
    const options = modelOptions as CursorModelOptions &
      DevinModelOptions &
      AntigravityModelOptions & { reasoningEffort?: string };
    return trimOrNull(options.reasoning) ?? trimOrNull(options.reasoningEffort);
  }
  return trimOrNull((modelOptions as Record<string, unknown>)[field] as string | undefined);
}

export function patchProviderEffort(
  provider: ProviderKind,
  modelOptions: ProviderOptions | null | undefined,
  effort: string | undefined,
): ProviderOptions | undefined {
  const field = getProviderEffortField(provider);
  const next: Record<string, unknown> = modelOptions ? { ...modelOptions } : {};
  if (usesAcpReasoningOption(provider)) {
    delete next.reasoningEffort;
  }
  if (!field) {
    return Object.keys(next).length > 0 ? (next as ProviderOptions) : undefined;
  }
  if (effort === undefined) {
    delete next[field];
  } else {
    next[field] = effort;
  }
  return Object.keys(next).length > 0 ? (next as ProviderOptions) : undefined;
}

export function buildNextProviderOptions(
  provider: ProviderKind,
  modelOptions: ProviderOptions | null | undefined,
  patch: Record<string, unknown>,
): ProviderOptions {
  const merged = { ...(modelOptions as Record<string, unknown> | undefined), ...patch };
  if ("reasoningEffort" in patch && usesAcpReasoningOption(provider)) {
    delete merged.reasoningEffort;
    merged.reasoning = patch.reasoningEffort;
  }
  switch (provider) {
    case "opencodeV2":
      return merged as ProviderModelOptions["opencodeV2"];
    case "codex":
      return merged as CodexModelOptions;
    case "copilot":
      return merged as CopilotModelOptions;
    case "opencode":
      return merged as OpencodeModelOptions;
    case "ohMyPi":
      return merged as ProviderModelOptions["ohMyPi"];
    case "pi":
      return merged as PiModelOptions;
    case "cursor":
      return merged as CursorModelOptions;
    case "devin":
      return merged as DevinModelOptions;
    case "antigravity":
      return merged as AntigravityModelOptions;
    case "claudeAgent":
      return merged as ClaudeModelOptions;
    case "muse":
      return merged as ProviderModelOptions["muse"];
    case "cliProxy":
      return merged as ProviderModelOptions["cliProxy"];
  }
}
