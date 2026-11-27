import { setTimeout as delay } from "node:timers/promises";

import { isUnsentOwnerError, markUnsent } from "./sshOwnerPickerProof.client.session.queue.ts";
import { PickerProofOwnerError } from "./sshOwnerPickerProof.codec.wire.ts";
import {
  sshOwnerProductionRecentlyLost,
  type SshOwnerProductionRegistration,
} from "./sshOwnerProductionRegistry.ts";

/**
 * Buffers a request across an owner loss instead of failing it (the reconnect window).
 *
 * When the live owner is lost, the boot layer respawns or re-attaches one with backoff
 * (`sshOwnerProductionRespawn`). A request that never reached the old owner (no live owner
 * yet, or refused unsent by a closing session) waits, bounded, for the next live owner and
 * runs once more there. A request that may have reached the owner is never replayed: its
 * typed outcome (`outcomeUnknown`, `ownerUnavailable` after send) surfaces unchanged.
 *
 * @module sshOwnerProductionRetry
 */

/** Longest a request waits for a respawned owner (the respawn backoff starts at 0.5 s). */
export const OWNER_REATTACH_WAIT_MS = 15_000;
const POLL_MS = 50;
/** A loss this recent may still be respawning (the backoff tops out at 30 s). */
const OWNER_LOSS_WINDOW_MS = 60_000;

type Read = () => SshOwnerProductionRegistration | undefined;

/** The live owner, failing typed (never sent) when none is open. */
export function requireLiveOwner(read: Read): SshOwnerProductionRegistration {
  const live = read();
  if (!live) throw markUnsent(new PickerProofOwnerError("ownerUnavailable"));
  return live;
}

async function nextOwner(
  read: Read,
  previous: SshOwnerProductionRegistration | undefined,
  waitMs: number,
  signal?: AbortSignal,
): Promise<SshOwnerProductionRegistration | undefined> {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const live = read();
    if (live && live !== previous) return live;
    if (Date.now() >= deadline || signal?.aborted) return undefined;
    await delay(POLL_MS, undefined, { ref: false });
  }
}

/** Runs `use` on the live owner; a never-sent refusal is retried once on the next owner. */
export async function withOwnerReattach<A>(
  read: Read,
  use: (live: SshOwnerProductionRegistration) => Promise<A>,
  options: { readonly waitMs?: number; readonly signal?: AbortSignal } = {},
): Promise<A> {
  const first = read();
  try {
    return await use(requireLiveOwner(() => first));
  } catch (error) {
    // Wait only across a real owner loss (this request's session closed, or a respawn is under
    // way); without any owner (production SSH off or refused at boot) fail at once.
    // Only a lost owner is waited out; a busy refusal (`ownerBusy`) surfaces at once.
    const lost = error instanceof PickerProofOwnerError && error.code === "ownerUnavailable";
    if (!lost || !isUnsentOwnerError(error)) throw error;
    if (first === undefined && !sshOwnerProductionRecentlyLost(OWNER_LOSS_WINDOW_MS)) throw error;
    const next = await nextOwner(
      read,
      first,
      options.waitMs ?? OWNER_REATTACH_WAIT_MS,
      options.signal,
    );
    if (!next) throw error;
    options.signal?.throwIfAborted();
    return use(next);
  }
}
