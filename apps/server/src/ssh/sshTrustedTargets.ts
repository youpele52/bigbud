/**
 * Execution targets whose host key the owner verified or pinned. Two sources: this process's
 * own trust approvals and authenticated listings, and the owner's private verified-target
 * record (`list_trusted_targets`), loaded when an owner opens so a host verified in an earlier
 * run is still a bigbud target for Git routing (U14/U15, U35) after a restart. Neither source
 * is the target's `known_hosts`, which also holds hosts bigbud never pinned.
 *
 * @module sshTrustedTargets
 */

type TrustedTargetLoader = () => Promise<ReadonlyArray<string>>;

const trusted = new Set<string>();
let loader: TrustedTargetLoader | undefined;
let loaded: Promise<void> | undefined;

export function recordTrustedSshTarget(executionTargetId: string): void {
  trusted.add(executionTargetId);
}

function ensureLoaded(): Promise<void> {
  const current = loader;
  if (!current) return Promise.resolve();
  loaded ??= current().then(
    (ids) => {
      for (const id of ids) trusted.add(id);
    },
    (cause: unknown) => {
      // Retried on the next read; until then the set is unknown (callers fail closed).
      if (loader === current) loaded = undefined;
      throw cause;
    },
  );
  return loaded;
}

/** Registers the open owner's record as a source and starts loading it. */
export function registerTrustedSshTargetLoader(load: TrustedTargetLoader): () => void {
  loader = load;
  loaded = undefined;
  ensureLoaded().catch(() => undefined);
  return () => {
    if (loader !== load) return;
    loader = undefined;
    loaded = undefined;
  };
}

/** Every trusted id; rejects while the owner's record cannot be read. */
export async function trustedSshTargetIds(): Promise<ReadonlyArray<string>> {
  await ensureLoaded();
  return [...trusted];
}

/** Test-only reset. */
export function resetTrustedSshTargetsForTest(): void {
  trusted.clear();
  loader = undefined;
  loaded = undefined;
}
