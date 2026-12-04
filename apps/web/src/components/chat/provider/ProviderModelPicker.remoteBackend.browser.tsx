import "../../../index.css";

import type { ServerProvider } from "@bigbud/contracts";
import { DEFAULT_UNIFIED_SETTINGS } from "@bigbud/contracts/settings";
import { page } from "vitest/browser";
import { describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { getCustomModelOptionsByProvider } from "../../../models/provider";
import { ProviderModelPicker } from "./ProviderModelPicker";
import { ProviderStatusBanner } from "./ProviderStatusBanner";

vi.mock("../../../rpc/backendScope.state", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../rpc/backendScope.state")>()),
  isBoundBackendWindow: () => true,
}));

function provider(
  kind: ServerProvider["provider"],
  overrides: Partial<ServerProvider> = {},
): ServerProvider {
  return {
    provider: kind,
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-11-27T00:00:00.000Z",
    models: [
      {
        slug: `${kind}-default`,
        name: `${kind} default`,
        isCustom: false,
        capabilities: {
          reasoningEffortLevels: [],
          supportsFastMode: false,
          supportsThinkingToggle: false,
          contextWindowOptions: [],
          promptInjectedEffortLevels: [],
        },
      },
    ],
    slashCommands: [],
    skills: [],
    ...overrides,
  } as ServerProvider;
}

describe("ProviderModelPicker in a bound remote backend window", () => {
  it("offers server-ready providers and explains server-side setup gaps", async () => {
    const providers = [
      provider("codex"),
      provider("claudeAgent", { installed: false, status: "error" }),
      provider("cursor", { status: "error", auth: { status: "unauthenticated" } }),
    ];
    const screen = await render(
      <ProviderModelPicker
        provider="codex"
        model="codex-default"
        lockedProvider={null}
        providers={providers}
        modelOptionsByProvider={getCustomModelOptionsByProvider(
          DEFAULT_UNIFIED_SETTINGS,
          providers,
          "codex",
          "codex-default",
        )}
        onProviderModelChange={vi.fn()}
      />,
    );
    try {
      await page.getByRole("button").click();
      const signedIn = page.getByRole("menuitem", { name: /^Codex/ });
      await expect.element(signedIn).toBeVisible();
      await expect.element(signedIn).not.toBeDisabled();
      const notInstalled = page.getByRole("menuitem", {
        name: /Claude.*Provider is not installed on this server/,
      });
      await expect.element(notInstalled).toBeDisabled();
      const notSignedIn = page.getByRole("menuitem", {
        name: /Cursor.*Provider login required on this server/,
      });
      await expect.element(notSignedIn).toBeDisabled();
    } finally {
      await screen.unmount();
    }
  });

  it("titles the status banner for the server and keeps the provider's login command", async () => {
    const status = provider("codex", {
      status: "error",
      auth: { status: "unauthenticated" },
      message: "Codex CLI is not authenticated. Run `codex login` and try again.",
    });
    const screen = await render(<ProviderStatusBanner status={status} threadId="remote-backend" />);
    try {
      await expect
        .element(page.getByText("Codex provider unavailable on this server"))
        .toBeVisible();
      await expect.element(page.getByText(/Run `codex login`/)).toBeVisible();
    } finally {
      await screen.unmount();
    }
  });
});
