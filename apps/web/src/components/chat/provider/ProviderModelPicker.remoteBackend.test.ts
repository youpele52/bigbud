import type { ServerProvider } from "@bigbud/contracts";
import { describe, expect, it } from "vitest";

import { getProviderModelAvailability } from "./ProviderModelPicker.models";

function provider(overrides: Partial<ServerProvider> = {}): ServerProvider {
  return {
    provider: "codex",
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-11-27T00:00:00.000Z",
    models: [],
    ...overrides,
  } as ServerProvider;
}

function availability(snapshot: ServerProvider, onRemoteBackend: boolean) {
  return getProviderModelAvailability({
    providers: [snapshot],
    provider: snapshot,
    modelCount: 1,
    onRemoteBackend,
  });
}

describe("getProviderModelAvailability in a remote backend window", () => {
  it("offers a provider that is installed and signed in on the server", () => {
    expect(availability(provider(), true)).toEqual({
      loading: false,
      unavailable: false,
      unavailableMessage: undefined,
    });
  });

  it("names the server when the provider is not installed there", () => {
    const snapshot = provider({ installed: false, status: "error" });
    expect(availability(snapshot, true)).toMatchObject({
      unavailable: true,
      unavailableMessage: "Provider is not installed on this server",
    });
    expect(availability(snapshot, false).unavailableMessage).toBe("Provider is not installed");
  });

  it("names the server when the provider is not signed in there", () => {
    const snapshot = provider({ status: "error", auth: { status: "unauthenticated" } });
    expect(availability(snapshot, true)).toMatchObject({
      unavailable: true,
      unavailableMessage: "Provider login required on this server",
    });
    expect(availability(snapshot, false).unavailableMessage).toBe("Provider login required");
  });
});
