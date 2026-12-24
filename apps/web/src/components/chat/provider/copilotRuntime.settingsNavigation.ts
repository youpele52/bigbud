import type { ProviderKind } from "@bigbud/contracts";
import { useRouter } from "@tanstack/react-router";
import { useMemo } from "react";

export const PROVIDER_SETTINGS_PATH = "/settings/providers";

/**
 * Href for Settings → Providers with one provider expanded. Href navigation stays valid for
 * routers that do not register the settings route type (mobile web shares these components).
 */
export function providerSettingsHref(provider: ProviderKind): string {
  return `${PROVIDER_SETTINGS_PATH}?${new URLSearchParams({ providers: JSON.stringify([provider]) })}`;
}

/**
 * Opens Settings → Providers with GitHub Copilot expanded. Returns undefined when the current
 * router has no provider settings page (mobile web) or there is no router at all.
 */
export function useOpenCopilotSettings(): (() => void) | undefined {
  const router = useRouter({ warn: false });
  const hasSettings = !!router && Object.hasOwn(router.routesByPath, PROVIDER_SETTINGS_PATH);
  return useMemo(
    () =>
      hasSettings
        ? () =>
            void router
              .navigate({ href: providerSettingsHref("copilot") })
              .catch((error: unknown) => console.warn("Failed to open Copilot settings", error))
        : undefined,
    [hasSettings, router],
  );
}
