import type { ProviderKind } from "@bigbud/contracts";

/** The automatic provider a draft settled on once the user started writing. */
export interface PinnedComposerProvider {
  readonly threadId: string;
  readonly provider: ProviderKind;
}

/**
 * While provider probes finish, the ranked automatic default can improve (for example, the
 * recently used provider becomes ready). That is fine on an empty composer, but once the draft
 * has content the provider must not change underneath the user, so the pick is pinned per draft.
 */
export function resolveAutomaticComposerProvider(
  live: ProviderKind | null,
  pinned: PinnedComposerProvider | null,
  threadId: string,
): ProviderKind | null {
  return pinned?.threadId === threadId ? pinned.provider : live;
}

/** Returns the same object when nothing changes, so callers can skip a state update. */
export function nextPinnedComposerProvider(input: {
  readonly pinned: PinnedComposerProvider | null;
  readonly live: ProviderKind | null;
  readonly threadId: string;
  readonly hasDraftContent: boolean;
}): PinnedComposerProvider | null {
  if (input.pinned?.threadId === input.threadId) return input.pinned;
  if (input.live && input.hasDraftContent)
    return { threadId: input.threadId, provider: input.live };
  return input.pinned === null ? input.pinned : null;
}
