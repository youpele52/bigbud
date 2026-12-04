/**
 * U24 owner-wide requests on the owner session. They name no target (the owner binds
 * none) and wait their turn in the session's FIFO queue like every other request.
 *
 * @module sshOwnerClient.client.session.ownerWide
 */
import type { SshOwnerClientOperation } from "./sshOwnerClient.codec.ts";
import type { Outcome } from "./sshOwnerClient.codec.outcome.ts";
import type { OwnerShutdownReport } from "./sshOwnerClient.codec.ownerShutdown.ts";
import { invalid } from "./sshOwnerClient.codec.wire.ts";
import { EMPTY, type TargetState } from "./sshOwnerClient.client.session.exchange.ts";

/**
 * A fresh owner-wide scope per request. The exchange records the generation a reply
 * reports on its scope; an owner-wide reply names no target, so sharing one scope let
 * an earlier reply's at-rest generation fail a later owner-wide request as a protocol
 * violation.
 */
export const ownerWideScope = (): TargetState => ({ targetId: "", generation: EMPTY });

/** Owner-private verified-target record (Request 210): accepts only the id list. */
export const makeListTrustedTargets =
  (execute: (operation: SshOwnerClientOperation) => Promise<Outcome>) =>
  async (): Promise<ReadonlyArray<string>> => {
    const outcome = await execute({ kind: "listTrustedTargets" });
    return outcome.kind === "trustedTargets" ? outcome.value : invalid();
  };

/** Drain-time owner shutdown (Request 194): accepts only the shutdown report. */
export const makeOwnerShutdown =
  (execute: (operation: SshOwnerClientOperation) => Promise<Outcome>) =>
  async (): Promise<OwnerShutdownReport> => {
    const outcome = await execute({ kind: "ownerShutdown" });
    return outcome.kind === "ownerShutdown" ? outcome.value : invalid();
  };
