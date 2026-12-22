import type { ProviderKind } from "@bigbud/contracts/orchestration/orchestration.provider.ts";
import type { WorkspaceIsolationProvider } from "@bigbud/contracts/server/rpc.workspaceAccess.ts";

import { stripBidiControls } from "./untrustedText.ts";

// Ordinary remote-workspace compatibility is not evidence that an extra root
// can be confined. Keep the refusal exhaustive as the provider catalog grows.
const unavailable = {
  claudeAgent: "Claude requires its private one-turn SDK session, not an ordinary login.",
  copilot: "Copilot requires its private one-turn stdio session, not an ordinary CLI session.",
  codex: "Codex requires its isolated app-server session, not native read-only mode.",
  cliProxy:
    "The alternate Claude harness does not have a qualified private credential and tool boundary.",
  cursor: "The Cursor ACP launcher does not provide a qualified private native process.",
  devin: "The Devin ACP session requires a login and has no qualified private model channel.",
  ohMyPi: "oh-my-pi native tools cannot be confined to the additional workspace roots.",
  pi: "Pi requires its private one-turn sandboxed SDK session, not an ordinary extension host.",
  opencodeV2:
    "The OpenCode V2 service does not provide a confined per-turn endpoint for extra roots.",
  opencode: "Legacy OpenCode threads are history-only.",
  muse: "Muse has no qualified scoped file adapter.",
  antigravity: "The Antigravity ACP session has no qualified scoped file adapter.",
} satisfies Record<ProviderKind, string>;

export function workspaceReferenceRefusal(provider: ProviderKind, hostLabel: string, name: string) {
  const target = stripBidiControls(JSON.stringify([hostLabel, name]));
  const supported: readonly WorkspaceIsolationProvider[] = [
    "claudeAgent",
    "copilot",
    "pi",
    "codex",
  ];
  const alternative = supported.some((p) => p === provider)
    ? "Select isolation in a fresh supervised local chat and reattach the reference."
    : "Choose a supported isolated provider in a new chat and reattach the reference.";
  return `Cannot use the workspace reference ${target}. ${unavailable[provider]} No turn was sent or file changed. ${alternative}`;
}
