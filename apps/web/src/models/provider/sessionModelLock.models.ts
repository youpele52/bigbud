import type { ProviderKind, ServerProvider } from "@bigbud/contracts";

/** Accessible explanation shown while a started session's model is pinned. */
export const SESSION_MODEL_LOCKED_REASON =
  "This provider's model is fixed after the session starts. Start a new thread to choose another model.";

/**
 * A started thread bound to a provider whose adapter reports
 * `sessionModelSwitch: "unsupported"` keeps its session model. Older servers omit
 * the capability, which applies no restriction.
 */
export function isSessionModelSelectionLocked(input: {
  readonly hasThreadStarted: boolean;
  readonly lockedProvider: ProviderKind | null;
  readonly providers: ReadonlyArray<ServerProvider>;
}): boolean {
  if (!input.hasThreadStarted || input.lockedProvider === null) return false;
  const snapshot = input.providers.find((status) => status.provider === input.lockedProvider);
  return snapshot?.sessionModelSwitch === "unsupported";
}

/**
 * Rejects a same-provider model update for a pinned session. A different provider
 * keeps its existing branch flow, which never mutates the pinned session.
 */
export function isLockedSessionModelChange(input: {
  readonly modelSelectionLocked: boolean;
  readonly lockedProvider: ProviderKind | null;
  readonly provider: ProviderKind;
}): boolean {
  return input.modelSelectionLocked && input.provider === input.lockedProvider;
}
