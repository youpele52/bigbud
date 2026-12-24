import { isActiveModelSelection } from "@bigbud/shared/providerLifecycle";
import {
  type ModelSelection,
  type HistoricalModelSelection,
  type ProviderKind,
  type ProviderModelOptions,
} from "@bigbud/contracts";

export function getProviderModelOptions(
  provider: "codex",
  options: ProviderModelOptions | null | undefined,
): ProviderModelOptions["codex"] | undefined;
export function getProviderModelOptions(
  provider: "claudeAgent",
  options: ProviderModelOptions | null | undefined,
): ProviderModelOptions["claudeAgent"] | undefined;
export function getProviderModelOptions(
  provider: "cliProxy",
  options: ProviderModelOptions | null | undefined,
): ProviderModelOptions["cliProxy"] | undefined;
export function getProviderModelOptions(
  provider: "copilot",
  options: ProviderModelOptions | null | undefined,
): ProviderModelOptions["copilot"] | undefined;
export function getProviderModelOptions(
  provider: "opencode",
  options: ProviderModelOptions | null | undefined,
): ProviderModelOptions["opencode"] | undefined;
export function getProviderModelOptions(
  provider: "cursor",
  options: ProviderModelOptions | null | undefined,
): ProviderModelOptions["cursor"] | undefined;
export function getProviderModelOptions(
  provider: "pi",
  options: ProviderModelOptions | null | undefined,
): ProviderModelOptions["pi"] | undefined;
export function getProviderModelOptions(
  provider: "ohMyPi",
  options: ProviderModelOptions | null | undefined,
): ProviderModelOptions["ohMyPi"] | undefined;
export function getProviderModelOptions(
  provider: "muse",
  options: ProviderModelOptions | null | undefined,
): ProviderModelOptions["muse"] | undefined;
export function getProviderModelOptions(
  provider: ProviderKind,
  options: ProviderModelOptions | null | undefined,
): ProviderModelOptions[ProviderKind] | undefined;
export function getProviderModelOptions(
  provider: ProviderKind,
  options: ProviderModelOptions | null | undefined,
): ProviderModelOptions[ProviderKind] | undefined {
  switch (provider) {
    case "codex":
      return options?.codex;
    case "claudeAgent":
      return options?.claudeAgent;
    case "cliProxy":
      return options?.cliProxy;
    case "copilot":
      return options?.copilot;
    case "opencode":
      return options?.opencode;
    case "opencodeV2":
      return options?.opencodeV2;
    case "cursor":
      return options?.cursor;
    case "pi":
    case "ohMyPi":
      return options?.[provider];
    case "muse":
      return options?.muse;
    case "antigravity":
      return options?.antigravity;
  }
}

export function createModelSelection(
  provider: "codex",
  model: string,
  options?: ProviderModelOptions["codex"],
): Extract<ModelSelection, { provider: "codex" }>;
export function createModelSelection(
  provider: "claudeAgent",
  model: string,
  options?: ProviderModelOptions["claudeAgent"],
): Extract<ModelSelection, { provider: "claudeAgent" }>;
export function createModelSelection(
  provider: "cliProxy",
  model: string,
  options?: ProviderModelOptions["cliProxy"],
): Extract<ModelSelection, { provider: "cliProxy" }>;
export function createModelSelection(
  provider: "copilot",
  model: string,
  options?: ProviderModelOptions["copilot"],
): Extract<ModelSelection, { provider: "copilot" }>;
export function createModelSelection(
  provider: "opencode",
  model: string,
  options?: ProviderModelOptions["opencode"],
): Extract<ModelSelection, { provider: "opencode" }>;
export function createModelSelection(
  provider: "pi",
  model: string,
  options?: ProviderModelOptions["pi"],
): Extract<ModelSelection, { provider: "pi" }>;
export function createModelSelection(
  provider: "ohMyPi",
  model: string,
  options?: ProviderModelOptions["ohMyPi"],
): Extract<ModelSelection, { provider: "ohMyPi" }>;
export function createModelSelection(
  provider: ProviderKind,
  model: string,
  options?: ProviderModelOptions[ProviderKind],
): ModelSelection;
export function createModelSelection(
  provider: ProviderKind,
  model: string,
  options?: ProviderModelOptions[ProviderKind],
): ModelSelection {
  switch (provider) {
    case "codex": {
      const codexOptions = options as ProviderModelOptions["codex"] | undefined;
      return codexOptions ? { provider, model, options: codexOptions } : { provider, model };
    }
    case "opencodeV2": {
      const v2Options = options as ProviderModelOptions["opencodeV2"] | undefined;
      return v2Options ? { provider, model, options: v2Options } : { provider, model };
    }
    case "claudeAgent": {
      const claudeOptions = options as ProviderModelOptions["claudeAgent"] | undefined;
      return claudeOptions ? { provider, model, options: claudeOptions } : { provider, model };
    }
    case "cliProxy": {
      const cliProxyOptions = options as ProviderModelOptions["cliProxy"] | undefined;
      return cliProxyOptions ? { provider, model, options: cliProxyOptions } : { provider, model };
    }
    case "copilot": {
      const copilotOptions = options as ProviderModelOptions["copilot"] | undefined;
      return copilotOptions ? { provider, model, options: copilotOptions } : { provider, model };
    }
    case "opencode": {
      const opencodeOptions = options as ProviderModelOptions["opencode"] | undefined;
      return opencodeOptions ? { provider, model, options: opencodeOptions } : { provider, model };
    }
    case "ohMyPi": {
      const ompOptions = options as ProviderModelOptions["ohMyPi"];
      return ompOptions ? { provider, model, options: ompOptions } : { provider, model };
    }
    case "pi": {
      const piOptions = options as ProviderModelOptions["pi"] | undefined;
      return piOptions ? { provider, model, options: piOptions } : { provider, model };
    }
    case "cursor": {
      const cursorOptions = options as ProviderModelOptions["cursor"] | undefined;
      return cursorOptions ? { provider, model, options: cursorOptions } : { provider, model };
    }
    case "antigravity": {
      const antigravityOptions = options as ProviderModelOptions["antigravity"] | undefined;
      return antigravityOptions
        ? { provider, model, options: antigravityOptions }
        : { provider, model };
    }
    case "devin": {
      const devinOptions = options as ProviderModelOptions["devin"] | undefined;
      return devinOptions ? { provider, model, options: devinOptions } : { provider, model };
    }
    case "muse": {
      const museOptions = options as ProviderModelOptions["muse"] | undefined;
      return museOptions ? { provider, model, options: museOptions } : { provider, model };
    }
  }
}

export function cloneModelSelection<T extends ModelSelection>(
  selection: T,
  overrides?: Partial<T>,
): T {
  return {
    ...selection,
    ...overrides,
  };
}

/** Composer and action APIs must never reuse a retired provider's stored selection. */
export function getRoutableModelSelection(
  selection: HistoricalModelSelection | null | undefined,
): ModelSelection | null {
  return isActiveModelSelection(selection) ? selection : null;
}
