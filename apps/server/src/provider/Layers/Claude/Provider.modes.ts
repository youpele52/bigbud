/**
 * Claude Code's native permission modes as one access-carrying Permissions list.
 *
 * Verified in Phase 0 (CLI 2.1.353, SDK 0.3.352): `setPermissionMode` applies `default`,
 * `acceptEdits`, `plan` and `auto` in-session; `bypassPermissions` only works when the
 * session started with `allowDangerouslySkipPermissions`, which bigbud passes exactly
 * when the thread starts at Full access. `dontAsk` stays internal to isolated sessions.
 * The legacy mapping is the adapter's existing one (`resolveBasePermissionMode`), with
 * Plan as an overlay that remembers the option it sits on. Clients show that overlay as a
 * separate Mode list (`separatePlan`); stored selections keep the single `mode` entry.
 *
 * @module Claude/Provider.modes
 */
import type { PermissionMode } from "@anthropic-ai/claude-agent-sdk";
import { RUNTIME_MODES, type RuntimeMode } from "@bigbud/contracts";
import type { ServerProviderModeGroup } from "@bigbud/contracts/server/server.providerModes.ts";
import { legacyModeKey } from "@bigbud/shared/providerModes";

import { resolveBasePermissionMode } from "./Adapter.session.permissions.ts";

export const CLAUDE_SELECTABLE_PERMISSION_MODES = [
  "default",
  "acceptEdits",
  "auto",
  "bypassPermissions",
] as const;
export type ClaudeSelectablePermissionMode = (typeof CLAUDE_SELECTABLE_PERMISSION_MODES)[number];

const option = (
  id: string,
  label: string,
  description: string,
  grantsAccess: RuntimeMode,
  requiresAccess: RuntimeMode = grantsAccess,
) => ({ id, label, description, grantsAccess, requiresAccess });

export function claudeModeGroup(): ServerProviderModeGroup {
  const legacySelection: Record<string, string> = {};
  for (const runtimeMode of RUNTIME_MODES) {
    legacySelection[legacyModeKey(runtimeMode, "default")] = resolveBasePermissionMode(runtimeMode);
    legacySelection[legacyModeKey(runtimeMode, "plan")] = "plan";
  }
  return {
    id: "mode",
    label: "Permissions",
    origin: "native",
    source: "seed",
    // The adapter declines reuse when bypass requires a fresh launch flag.
    apply: "in-session",
    carriesAccess: true,
    separatePlan: true,
    options: [
      {
        ...option(
          "default",
          "Ask before edits",
          "Asks before each edit or command",
          "approval-required",
        ),
        isDefault: true,
      },
      option(
        "acceptEdits",
        "Accept edits",
        "Edits files without asking; asks for commands",
        "auto-accept-edits",
      ),
      // Claude's classifier approves actions itself, so choosing it needs Full access.
      option(
        "auto",
        "Auto",
        "Claude decides which actions need your approval",
        "auto-accept-edits",
        "full-access",
      ),
      option(
        "bypassPermissions",
        "Bypass permissions",
        "Runs everything without asking",
        "full-access",
      ),
      {
        ...option("plan", "Plan", "Plans before it changes anything", "approval-required"),
        interaction: "plan" as const,
      },
    ],
    legacySelection,
  };
}

const isSelectable = (value: string | undefined): value is ClaudeSelectablePermissionMode =>
  CLAUDE_SELECTABLE_PERMISSION_MODES.some((mode) => mode === value);

/**
 * The permission mode a turn runs in. Plan wins; otherwise the native selection, else the
 * session's base mode. `bypassPermissions` is only honoured when the session started with
 * it, because Claude refuses it otherwise.
 */
export function claudePermissionModeForTurn(input: {
  readonly selected: { readonly option: string; readonly base?: string | undefined } | undefined;
  readonly interactionMode: "default" | "plan" | undefined;
  readonly basePermissionMode: PermissionMode | undefined;
}): PermissionMode | undefined {
  if (input.interactionMode === "plan") return "plan";
  if (input.interactionMode !== "default") return undefined;
  const selected = input.selected?.option;
  if (isSelectable(selected)) {
    if (selected === "bypassPermissions" && input.basePermissionMode !== "bypassPermissions") {
      return input.basePermissionMode ?? "default";
    }
    return selected;
  }
  return input.basePermissionMode ?? "default";
}
