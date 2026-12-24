import type {
  HistoricalModelSelection,
  RuntimeMode,
  ProviderInteractionMode,
} from "@bigbud/contracts";
import { qualifiedModeGroups } from "../provider/providerModeDiscovery.ts";
import { selectionFromLegacy, selectionWithinCeiling } from "@bigbud/shared/providerModes";
/**
 * Shared validation for provider-mode selections, used before dispatch.
 *
 * The decider is pure and cannot read provider snapshots, so every path that sets a
 * selection (WebSocket clients, mobile, server-originated dispatches) resolves it here:
 * the selection is checked against the provider's published groups and the two legacy
 * values are derived once, then stored in the command and event.
 *
 * @module providerModeCommand
 */
import type { ServerProvider } from "@bigbud/contracts";
import type { ProviderModeSelection } from "@bigbud/contracts/orchestration/orchestration.providerModes.ts";
import {
  deriveProviderModes,
  validateProviderModeSelection,
  type DerivedProviderModes,
  type ProviderModeSelectionIssue,
} from "@bigbud/shared/providerModes";

export type ResolvedProviderModeSelection =
  | ({ readonly ok: true; readonly selection: ProviderModeSelection } & DerivedProviderModes)
  | { readonly ok: false; readonly message: string };

function describeIssue(issue: ProviderModeSelectionIssue): string {
  switch (issue.kind) {
    case "unknown-group":
      return `unknown mode group "${issue.groupId}"`;
    case "unknown-option":
      return `unknown option "${issue.optionId}" in mode group "${issue.groupId}"`;
    case "unavailable-option":
      return `option "${issue.optionId}" in mode group "${issue.groupId}" is unavailable${
        issue.reason ? `: ${issue.reason}` : ""
      }`;
  }
}

/** Validates a selection for one provider and derives its legacy values. */
export function resolveProviderModeSelection(input: {
  readonly provider: string;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly selection: ProviderModeSelection;
}): ResolvedProviderModeSelection {
  const snapshot = input.providers.find((entry) => entry.provider === input.provider);
  const groups = snapshot?.modeGroups;
  if (!groups || groups.length === 0) {
    return { ok: false, message: `Provider "${input.provider}" publishes no mode groups.` };
  }
  const issues = validateProviderModeSelection(groups, input.selection);
  if (issues.length > 0) {
    return {
      ok: false,
      message: `Invalid mode selection for ${input.provider}: ${issues.map(describeIssue).join("; ")}.`,
    };
  }
  // Keep only the provider's groups, in their published order.
  const selection: Record<string, ProviderModeSelection[string]> = {};
  for (const group of groups) {
    const entry = input.selection[group.id];
    if (entry !== undefined) selection[group.id] = entry;
  }
  return { ok: true, selection, ...deriveProviderModes(groups, selection) };
}

/**
 * The selection a new thread inherits from its source (fork, branch copy, delegation).
 * Only a thread on the same provider with the same legacy values can reuse the source's
 * selection; otherwise null, so the new thread derives it from its copied legacy values.
 */
export function inheritedProviderModeSelection(input: {
  readonly source: {
    readonly provider: string;
    readonly providerModeSelection?: ProviderModeSelection | null | undefined;
    readonly runtimeMode: string;
    readonly interactionMode: string;
  };
  readonly target: {
    readonly provider: string;
    readonly runtimeMode: string;
    readonly interactionMode: string;
  };
}): ProviderModeSelection | null {
  const { source, target } = input;
  if (!source.providerModeSelection) return null;
  return source.provider === target.provider &&
    source.runtimeMode === target.runtimeMode &&
    source.interactionMode === target.interactionMode
    ? source.providerModeSelection
    : null;
}

/**
 * `{ providerModeSelection }` for an adapter input, only while the thread's stored selection
 * still describes the legacy values the session or turn runs with.
 */
export function adapterProviderModeSelection(
  thread: {
    readonly providerModeSelection?: ProviderModeSelection | null | undefined;
    readonly runtimeMode: string;
    readonly interactionMode: string;
  },
  running: {
    readonly runtimeMode?: string | undefined;
    readonly interactionMode?: string | undefined;
  },
): { readonly providerModeSelection?: ProviderModeSelection } {
  if (!thread.providerModeSelection) return {};
  if (running.runtimeMode !== undefined && running.runtimeMode !== thread.runtimeMode) return {};
  if (running.interactionMode !== undefined && running.interactionMode !== thread.interactionMode)
    return {};
  return { providerModeSelection: thread.providerModeSelection };
}

/** Peer and unattended callers own a legacy ceiling, not a blanket grant to every native option. */
export function withinProviderModeCeiling(
  thread: {
    readonly modelSelection: Pick<HistoricalModelSelection, "provider">;
    readonly runtimeMode: RuntimeMode;
    readonly interactionMode: ProviderInteractionMode;
    readonly providerModeSelection?: ProviderModeSelection | null | undefined;
  },
  ceiling: RuntimeMode,
) {
  if (thread.modelSelection.provider === "kilocode") return false;
  const groups = qualifiedModeGroups(thread.modelSelection.provider);
  const selection =
    thread.providerModeSelection ??
    selectionFromLegacy(groups, thread.runtimeMode, thread.interactionMode);
  return !!selection && selectionWithinCeiling(groups, selection, ceiling);
}
