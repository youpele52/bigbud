import {
  DEFAULT_MODEL_BY_PROVIDER,
  type ModelSelection,
  type ProviderKind,
  type ProviderModelOptions,
} from "@bigbud/contracts";
import { cloneModelSelection, createModelSelection } from "../../models/provider";

/** Applies provider options to the current selection, or to the provider default model. */
export function upsertModelSelectionWithOptions(
  provider: ProviderKind,
  current: ModelSelection | undefined,
  options: ProviderModelOptions[ProviderKind],
): ModelSelection {
  switch (provider) {
    case "opencodeV2": {
      const v2Options = options as NonNullable<ProviderModelOptions["opencodeV2"]>;
      return current?.provider === "opencodeV2"
        ? cloneModelSelection(current, { options: v2Options })
        : createModelSelection("opencodeV2", DEFAULT_MODEL_BY_PROVIDER.opencodeV2, v2Options);
    }
    case "codex": {
      const codexOptions = options as NonNullable<ProviderModelOptions["codex"]>;
      return current?.provider === "codex"
        ? cloneModelSelection(current, { options: codexOptions })
        : createModelSelection("codex", DEFAULT_MODEL_BY_PROVIDER.codex, codexOptions);
    }
    case "claudeAgent": {
      const claudeOptions = options as NonNullable<ProviderModelOptions["claudeAgent"]>;
      return current?.provider === "claudeAgent"
        ? cloneModelSelection(current, { options: claudeOptions })
        : createModelSelection("claudeAgent", DEFAULT_MODEL_BY_PROVIDER.claudeAgent, claudeOptions);
    }
    case "cliProxy": {
      const cliProxyOptions = options as NonNullable<ProviderModelOptions["cliProxy"]>;
      return current?.provider === "cliProxy"
        ? cloneModelSelection(current, { options: cliProxyOptions })
        : createModelSelection("cliProxy", DEFAULT_MODEL_BY_PROVIDER.cliProxy, cliProxyOptions);
    }
    case "copilot": {
      const copilotOptions = options as NonNullable<ProviderModelOptions["copilot"]>;
      return current?.provider === "copilot"
        ? cloneModelSelection(current, { options: copilotOptions })
        : createModelSelection("copilot", DEFAULT_MODEL_BY_PROVIDER.copilot, copilotOptions);
    }
    case "opencode": {
      const opencodeOptions = options as NonNullable<ProviderModelOptions["opencode"]>;
      return current?.provider === "opencode"
        ? cloneModelSelection(current, { options: opencodeOptions })
        : createModelSelection("opencode", DEFAULT_MODEL_BY_PROVIDER.opencode, opencodeOptions);
    }
    case "ohMyPi": {
      const ohMyPiOptions = options as NonNullable<ProviderModelOptions["ohMyPi"]>;
      return current?.provider === "ohMyPi"
        ? cloneModelSelection(current, { options: ohMyPiOptions })
        : createModelSelection("ohMyPi", DEFAULT_MODEL_BY_PROVIDER.ohMyPi, ohMyPiOptions);
    }
    case "pi": {
      const piOptions = options as NonNullable<ProviderModelOptions["pi"]>;
      return current?.provider === "pi"
        ? cloneModelSelection(current, { options: piOptions })
        : createModelSelection("pi", DEFAULT_MODEL_BY_PROVIDER.pi, piOptions);
    }
    case "cursor": {
      const cursorOptions = options as NonNullable<ProviderModelOptions["cursor"]>;
      return current?.provider === "cursor"
        ? cloneModelSelection(current, { options: cursorOptions })
        : createModelSelection("cursor", DEFAULT_MODEL_BY_PROVIDER.cursor, cursorOptions);
    }
    case "devin": {
      const devinOptions = options as NonNullable<ProviderModelOptions["devin"]>;
      return current?.provider === "devin"
        ? cloneModelSelection(current, { options: devinOptions })
        : createModelSelection("devin", DEFAULT_MODEL_BY_PROVIDER.devin, devinOptions);
    }
    case "antigravity": {
      const antigravityOptions = options as NonNullable<ProviderModelOptions["antigravity"]>;
      return current?.provider === "antigravity"
        ? cloneModelSelection(current, { options: antigravityOptions })
        : createModelSelection(
            "antigravity",
            DEFAULT_MODEL_BY_PROVIDER.antigravity,
            antigravityOptions,
          );
    }
    case "muse": {
      const museOptions = options as NonNullable<ProviderModelOptions["muse"]>;
      return current?.provider === "muse"
        ? cloneModelSelection(current, { options: museOptions })
        : createModelSelection("muse", DEFAULT_MODEL_BY_PROVIDER.muse, museOptions);
    }
  }
}
