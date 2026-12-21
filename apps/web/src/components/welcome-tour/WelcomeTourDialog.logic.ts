import type { ServerProvider } from "@bigbud/contracts";

import type { WelcomeTourMode } from "../../stores/ui/welcomeTour.store";

export type WelcomeTourStep = "name" | "providers" | "voice" | "agent-access" | "file-access";

export function welcomeTourSteps(
  mode: WelcomeTourMode,
  includeVoice = false,
): ReadonlyArray<WelcomeTourStep> {
  if (mode === "file-access") return ["file-access"];
  // Agent access comes before File Access, which stays the finishing step.
  return includeVoice
    ? ["name", "providers", "voice", "agent-access", "file-access"]
    : ["name", "providers", "agent-access", "file-access"];
}

/**
 * Marks the tour and the first-launch questions as answered, without a level. Skipping the
 * agent access question keeps the saved default (Full access unless changed).
 */
export const WELCOME_TOUR_SEEN_PATCH = {
  hasSeenWelcomeTour: true,
  hasSeenFileAccessPrompt: true,
  hasSeenAgentAccessPrompt: true,
} as const;

/** `null` while the server has not reported provider status yet. */
export function countDiscoveredProviders(
  serverProviders: ReadonlyArray<ServerProvider>,
): number | null {
  if (serverProviders.length === 0) return null;
  return serverProviders.filter((provider) => provider.installed).length;
}

export function describeDiscoveredProviders(found: number | null): string {
  if (found === null) return "bigbud is checking which AI providers are on this computer.";
  if (found === 0) return "bigbud didn’t find an AI provider on this computer yet.";
  return `bigbud found ${found} AI ${found === 1 ? "provider" : "providers"} on this computer.`;
}
