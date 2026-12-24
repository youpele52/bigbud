import {
  PROVIDER_DISPLAY_NAMES,
  PROVIDER_KINDS,
} from "@bigbud/contracts/constants/provider.constant.ts";
import type { ProviderKind } from "@bigbud/contracts/orchestration/orchestration.provider.ts";
import type {
  MaintenanceProgram,
  MaintenanceSnapshot,
} from "@bigbud/contracts/server/maintenance.ts";

/** CLIProxyAPI also serves Claude Code, so a Claude Code update affects both. */
function affectsProvider(program: MaintenanceProgram, provider: ProviderKind): boolean {
  return program.id === provider || (program.id === "claudeAgent" && provider === "cliProxy");
}

export function providerUpdatingMessage(provider: ProviderKind): string {
  return `${PROVIDER_DISPLAY_NAMES[provider]} is updating. Your message will send when it finishes.`;
}

/** Why queued messages for these providers are waiting on a tool update, or null. */
export function describeHeldProvider(
  snapshot: MaintenanceSnapshot | null,
  providers: ReadonlyArray<string | undefined>,
): string | null {
  if (!snapshot) return null;
  for (const provider of PROVIDER_KINDS) {
    if (!providers.includes(provider)) continue;
    const programs = snapshot.programs.filter((program) => affectsProvider(program, provider));
    if (programs.some((program) => program.needsAppRestart)) {
      return `${PROVIDER_DISPLAY_NAMES[provider]} was updated, but bigbud couldn't reconnect. Your message will send after you restart bigbud.`;
    }
    // The server knows what it really holds; an update can also wait without holding any chat.
    if (snapshot.programs.some(({ operation }) => operation?.holds.includes(provider))) {
      return providerUpdatingMessage(provider);
    }
  }
  return null;
}
