import { setTimeout as delay } from "node:timers/promises";

import { isUnsentOwnerError, markUnsent } from "./sshOwnerClient.client.session.queue.ts";
import { SshOwnerClientOwnerError } from "./sshOwnerClient.codec.wire.ts";
import type { DispatchRecord } from "./sshOwnerClient.client.session.bind.ts";
import { SSH_OWNER_RESPAWN_WINDOW_MS } from "./sshOwnerProductionRespawn.ts";
import {
  sshOwnerProductionRecentlyLost,
  type SshOwnerProductionRegistration,
  type SshOwnerTerminalRegistration,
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

/** Longest a request waits for a respawned owner: the shared respawn window. */
export const OWNER_REATTACH_WAIT_MS = SSH_OWNER_RESPAWN_WINDOW_MS;
const POLL_MS = 50;
/** A loss this recent may still be respawning. */
const OWNER_LOSS_WINDOW_MS = SSH_OWNER_RESPAWN_WINDOW_MS;

type Read<Owner extends SshOwnerTerminalRegistration> = () => Owner | undefined;

/** The live owner, failing typed (never sent) when none is open. */
export function requireLiveOwner<Owner extends SshOwnerTerminalRegistration>(
  read: Read<Owner>,
): Owner {
  const live = read();
  if (!live) throw markUnsent(new SshOwnerClientOwnerError("ownerUnavailable"));
  return live;
}

async function nextOwner<Owner extends SshOwnerTerminalRegistration>(
  read: Read<Owner>,
  previous: Owner | undefined,
  waitMs: number,
  signal?: AbortSignal,
): Promise<Owner | undefined> {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const live = read();
    if (live && live !== previous) return live;
    if (Date.now() >= deadline || signal?.aborted) return undefined;
    await delay(POLL_MS, undefined, { ref: false });
  }
}

/**
 * Runs `use` on the live owner; a never-sent refusal is retried once on the next owner.
 *
 * `use` may make several requests, so the whole callback runs again only when none of the
 * requests it sent was unsafe to repeat: `use` binds with the given `dispatches` record, which
 * notes every non-replay-safe request that reached the owner. A callback that sent a mutation
 * before the owner was lost surfaces the loss instead of running the mutation twice.
 */
export function withOwnerReattach<A>(
  read: Read<SshOwnerProductionRegistration>,
  use: (live: SshOwnerProductionRegistration, dispatches: DispatchRecord) => Promise<A>,
  options?: { readonly waitMs?: number; readonly signal?: AbortSignal },
): Promise<A>;
export function withOwnerReattach<A>(
  read: Read<SshOwnerTerminalRegistration>,
  use: (live: SshOwnerTerminalRegistration, dispatches: DispatchRecord) => Promise<A>,
  options?: { readonly waitMs?: number; readonly signal?: AbortSignal },
): Promise<A>;
export async function withOwnerReattach<A, Owner extends SshOwnerTerminalRegistration>(
  read: Read<Owner>,
  use: (live: Owner, dispatches: DispatchRecord) => Promise<A>,
  options: { readonly waitMs?: number; readonly signal?: AbortSignal } = {},
): Promise<A> {
  const first = read();
  const dispatches: DispatchRecord = { unsafe: false };
  try {
    return await use(
      requireLiveOwner(() => first),
      dispatches,
    );
  } catch (error) {
    if (dispatches.unsafe) throw error;
    // Wait only across a real owner loss (this request's session closed, or a respawn is under
    // way); without any owner (production SSH off or refused at boot) fail at once.
    // Only a lost owner is waited out; a busy refusal (`ownerBusy`) surfaces at once.
    const lost = error instanceof SshOwnerClientOwnerError && error.code === "ownerUnavailable";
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
    return use(next, { unsafe: false });
  }
}
