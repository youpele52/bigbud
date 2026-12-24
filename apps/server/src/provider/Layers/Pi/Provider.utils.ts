import type {
  ModelCapabilities,
  PiThinkingLevel,
  ServerProviderModel,
  ServerProviderSkill,
  ServerProviderSlashCommand,
} from "@bigbud/contracts";
import { PI_THINKING_LEVEL_OPTIONS } from "@bigbud/contracts";
import { withEffortProvenance } from "@bigbud/shared/model";

import { providerModelsFromSettings } from "../../providerSnapshot";
import { getSubProviderDisplayName } from "../../subProviderDisplayNames";
import type { PiRpcModel, PiRpcSlashCommand } from "./RpcProcess.ts";

export const EMPTY_MODEL_CAPABILITIES: ModelCapabilities = withEffortProvenance(
  {
    reasoningEffortLevels: [],
    supportsFastMode: false,
    supportsThinkingToggle: false,
    contextWindowOptions: [],
    promptInjectedEffortLevels: [],
  },
  "unknown",
  "unknown",
);

function getPiThinkingLevels(model: PiRpcModel): ReadonlyArray<PiThinkingLevel> {
  if (model.reasoning !== true) return ["off"];

  return PI_THINKING_LEVEL_OPTIONS.filter((level) => {
    const mapped = model.thinkingLevelMap?.[level];
    if (mapped === null) return false;
    return level !== "xhigh" || mapped !== undefined;
  });
}

function getPiModelCapabilities(model: PiRpcModel): ModelCapabilities {
  const levels = getPiThinkingLevels(model);
  return withEffortProvenance(
    {
      ...EMPTY_MODEL_CAPABILITIES,
      reasoningEffortLevels: levels.map((value) => ({
        value,
        label: value === "xhigh" ? "Extra High" : value.charAt(0).toUpperCase() + value.slice(1),
      })),
    },
    model.reasoning === true
      ? "verified-supported"
      : model.reasoning === false
        ? "verified-unsupported"
        : "unknown",
    "live",
  );
}

export function buildPiModels(
  models: ReadonlyArray<PiRpcModel>,
  customModels: ReadonlyArray<string>,
): ReadonlyArray<ServerProviderModel> {
  return buildPiFamilyModels("pi", models, customModels, getPiModelCapabilities);
}

/** Both CLIs expose upstream provider + model identities, not globally unique model slugs. */
export function buildPiFamilyModels<T extends Pick<PiRpcModel, "provider" | "name" | "id">>(
  provider: "pi" | "ohMyPi",
  models: ReadonlyArray<T>,
  customModels: ReadonlyArray<string>,
  capabilitiesFor: (model: T) => ModelCapabilities,
): ReadonlyArray<ServerProviderModel> {
  const builtInModels = models.map((model) => {
    const name = model.name.trim();
    return {
      slug: model.id,
      name: name.length > 0 ? name : model.id,
      isCustom: false,
      group: getSubProviderDisplayName(model.provider),
      subProviderID: model.provider,
      capabilities: capabilitiesFor(model),
    } satisfies ServerProviderModel;
  });

  return providerModelsFromSettings(
    builtInModels,
    provider,
    customModels,
    EMPTY_MODEL_CAPABILITIES,
  );
}

function dedupeSlashCommands(
  commands: ReadonlyArray<ServerProviderSlashCommand>,
): ReadonlyArray<ServerProviderSlashCommand> {
  const deduped = new Map<string, ServerProviderSlashCommand>();

  for (const command of commands) {
    const name = command.name.trim();
    if (!name) {
      continue;
    }

    const key = name.toLowerCase();
    const existing = deduped.get(key);
    if (!existing) {
      deduped.set(key, { ...command, name });
      continue;
    }

    deduped.set(key, {
      ...existing,
      ...(existing.description
        ? {}
        : command.description
          ? { description: command.description }
          : {}),
    });
  }

  return [...deduped.values()];
}

export function mapPiSlashCommands(
  commands: ReadonlyArray<PiRpcSlashCommand>,
): ReadonlyArray<ServerProviderSlashCommand> {
  return dedupeSlashCommands(
    commands.flatMap((command) => {
      const name = command.name.trim();
      if (!name) {
        return [];
      }

      const description = command.description?.trim();
      return [
        {
          name,
          ...(description ? { description } : {}),
        } satisfies ServerProviderSlashCommand,
      ];
    }),
  );
}

function normalizePiSkillName(name: string): string | undefined {
  const trimmed = name.trim();
  if (!trimmed.startsWith("skill:")) {
    return undefined;
  }

  const skillName = trimmed.slice("skill:".length).trim();
  return skillName.length > 0 ? skillName : undefined;
}

export function buildPiSkills(
  commands: ReadonlyArray<PiRpcSlashCommand>,
): ReadonlyArray<ServerProviderSkill> {
  const deduped = new Map<string, ServerProviderSkill>();

  for (const command of commands) {
    if (command.source !== "skill") {
      continue;
    }

    const name = normalizePiSkillName(command.name);
    const sourcePath = command.path?.trim();
    if (!name || !sourcePath) {
      continue;
    }

    const key = name.toLowerCase();
    const existing = deduped.get(key);
    if (existing) {
      if (!existing.description && command.description?.trim()) {
        deduped.set(key, {
          ...existing,
          description: command.description.trim(),
        });
      }
      continue;
    }

    deduped.set(key, {
      name,
      path: sourcePath,
      enabled: true,
      ...(command.description?.trim() ? { description: command.description.trim() } : {}),
      ...(command.location ? { scope: command.location } : {}),
    } satisfies ServerProviderSkill);
  }

  return [...deduped.values()];
}

export function inferPiAuthStatus(input: {
  readonly models: ReadonlyArray<PiRpcModel>;
  readonly detail?: string;
}): {
  readonly status: "ready" | "error";
  readonly auth: "authenticated" | "unauthenticated" | "unknown";
  readonly message?: string;
} {
  if (input.models.length > 0) {
    return {
      status: "ready",
      auth: "authenticated",
    };
  }

  const detail = input.detail?.trim();
  const lower = detail?.toLowerCase() ?? "";
  const unauthenticated =
    lower.includes("api key") ||
    lower.includes("oauth") ||
    lower.includes("credential") ||
    lower.includes("not authenticated") ||
    lower.includes("unauthorized") ||
    lower.includes("forbidden") ||
    lower.includes("login");

  return {
    status: "error",
    auth: unauthenticated ? "unauthenticated" : "unknown",
    message:
      detail && detail.length > 0
        ? detail
        : "Pi is installed but no models are available. Configure a provider in Pi and try again.",
  };
}
