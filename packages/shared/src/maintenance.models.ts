import type { ServerProvider } from "@bigbud/contracts/server/server.providers.ts";

export const isolatedRepairProvider = "claudeAgent" as const;
export function isolatedRepairModels(providers: readonly ServerProvider[]) {
  const provider = providers.find((p) => p.provider === isolatedRepairProvider);
  if (
    !provider?.enabled ||
    !provider.installed ||
    provider.status !== "ready" ||
    provider.auth.status !== "authenticated"
  )
    return [];
  return provider.models.filter(
    (m) => !m.isCustom && !m.subProviderID && m.availability !== "requires-setup",
  );
}
