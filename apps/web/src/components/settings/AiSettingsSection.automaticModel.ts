import type { ServerProvider } from "@bigbud/contracts";
import type { UnifiedSettings } from "@bigbud/contracts/settings";
import { useQuery } from "@tanstack/react-query";

import { getCustomModelOptionsByProvider } from "../../models/provider";
import { ensureNativeApi } from "../../rpc/nativeApi";
import { automaticTextGenerationLabel, textGenerationModelLabel } from "./AiSettingsSection.models";

export const RECENT_SUCCESSFUL_MODEL_QUERY_KEY = ["server", "recent-successful-model"] as const;

/**
 * Label for the "Automatic" text generation model. The server's in-memory recent model is
 * re-read whenever the settings page mounts or the window regains focus; there is no polling.
 */
export function useAutomaticTextGenerationLabel(
  enabled: boolean,
  settings: UnifiedSettings,
  serverProviders: ReadonlyArray<ServerProvider>,
): string {
  const query = useQuery({
    queryKey: RECENT_SUCCESSFUL_MODEL_QUERY_KEY,
    queryFn: () => ensureNativeApi().server.getRecentSuccessfulModel(),
    enabled,
    staleTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
  });
  // Older servers lack the RPC; fall back to the plain label instead of a misleading name.
  if (!query.isSuccess) return automaticTextGenerationLabel(undefined);
  const recent = query.data;
  if (recent === null) return automaticTextGenerationLabel(null);
  const options =
    getCustomModelOptionsByProvider(settings, serverProviders, recent.provider, recent.model)[
      recent.provider
    ] ?? [];
  return automaticTextGenerationLabel(textGenerationModelLabel(recent, options));
}
