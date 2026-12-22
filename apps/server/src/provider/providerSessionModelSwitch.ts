/**
 * Snapshot-facing copy of each production adapter's `capabilities.sessionModelSwitch`.
 *
 * Provider snapshots are built without adapter instances, so this table mirrors the
 * adapter declarations. `providerSessionModelSwitch.test.ts` fails when an adapter's
 * literal and this entry drift apart. Clients use `unsupported` to pin a started
 * session's model; absent snapshot values (older servers) apply no restriction.
 *
 * @module providerSessionModelSwitch
 */
import type { ProviderKind } from "@bigbud/contracts";
import type { ServerProviderSessionModelSwitch } from "@bigbud/contracts/server/server.providers.ts";

export const PROVIDER_SESSION_MODEL_SWITCH: {
  readonly [Provider in ProviderKind]: ServerProviderSessionModelSwitch;
} = {
  antigravity: "in-session",
  claudeAgent: "in-session",
  cliProxy: "unsupported",
  codex: "in-session",
  copilot: "restart-session",
  cursor: "in-session",
  devin: "in-session",
  muse: "in-session",
  opencode: "unsupported",
  opencodeV2: "in-session",
  ohMyPi: "in-session",
  pi: "in-session",
};
