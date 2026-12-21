import { Schema } from "effect";
import { describe, expect, it } from "vitest";

import { ProviderModeSelection } from "../orchestration/orchestration.providerModes";
import { ServerProvider } from "./server.providers";
import { ServerProviderModeGroup } from "./server.providerModes";

const decodeGroup = Schema.decodeUnknownSync(ServerProviderModeGroup);

const accessGroup = {
  id: "access",
  label: "Access",
  origin: "bigbud",
  source: "seed",
  apply: "restart-session",
  carriesAccess: true,
  options: [
    {
      id: "full-access",
      label: "Full access",
      isDefault: true,
      grantsAccess: "full-access",
      requiresAccess: "full-access",
    },
  ],
  legacySelection: { "full-access:default": "full-access" },
};

const baseProvider = {
  provider: "codex",
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-12-21T10:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
};

describe("server provider mode groups", () => {
  it("decodes a seed group", () => {
    expect(decodeGroup(accessGroup).options[0]?.grantsAccess).toBe("full-access");
  });

  it("decodes a live native group with plan and unavailable options", () => {
    const group = decodeGroup({
      ...accessGroup,
      id: "mode",
      origin: "native",
      source: "live",
      apply: "in-session",
      options: [
        {
          id: "plan",
          label: "Plan",
          grantsAccess: "approval-required",
          requiresAccess: "approval-required",
          interaction: "plan",
        },
        {
          id: "yolo",
          label: "Yolo",
          available: false,
          unavailableReason: "Not qualified yet",
          grantsAccess: "full-access",
          requiresAccess: "full-access",
        },
      ],
    });
    expect(group.options.map((option) => option.id)).toEqual(["plan", "yolo"]);
  });

  it("rejects unknown access levels", () => {
    expect(() =>
      decodeGroup({
        ...accessGroup,
        options: [{ id: "x", label: "X", grantsAccess: "root", requiresAccess: "root" }],
      }),
    ).toThrow();
  });

  it("keeps providers from older servers decodable without mode groups", () => {
    const provider = Schema.decodeUnknownSync(ServerProvider)(baseProvider);
    expect(provider.modeGroups).toBeUndefined();
    const withGroups = Schema.decodeUnknownSync(ServerProvider)({
      ...baseProvider,
      modeGroups: [accessGroup],
    });
    expect(withGroups.modeGroups?.[0]?.id).toBe("access");
  });

  it("decodes a selection with a plan base", () => {
    expect(
      Schema.decodeUnknownSync(ProviderModeSelection)({
        mode: { option: "plan", base: "bypassPermissions" },
      }),
    ).toEqual({ mode: { option: "plan", base: "bypassPermissions" } });
  });
});
