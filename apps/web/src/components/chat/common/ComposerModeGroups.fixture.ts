import type { ServerProviderModeGroup } from "@bigbud/contracts/server/server.providerModes.ts";

export const accessFixture: ServerProviderModeGroup = {
  id: "access",
  label: "Access",
  origin: "bigbud",
  source: "seed",
  apply: "restart-session",
  carriesAccess: true,
  options: (
    [
      ["approval-required", "Supervised"],
      ["auto-accept-edits", "Auto-accept edits"],
      ["full-access", "Full access"],
    ] as const
  ).map(([id, label]) => ({ id, label, grantsAccess: id, requiresAccess: id })),
  legacySelection: {
    "approval-required:default": "approval-required",
    "auto-accept-edits:default": "auto-accept-edits",
    "full-access:default": "full-access",
  },
};
