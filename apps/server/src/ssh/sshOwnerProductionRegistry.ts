import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";

import type { SshOwnerProductionHandle } from "./sshOwnerProductionClient.ts";
import type { SshOwnerClientBoundTarget } from "./sshOwnerClient.client.session.types.ts";
import type { TargetBinding } from "./sshOwnerClient.client.session.bind.ts";
import type { RemoteAgentOwner } from "../remote-agent/remoteAgentOwners.ts";
import type { SshOwnerTargetDescriptor } from "./sshOwnerProductionClient.launch.ts";

/** Terminal verbs exposed to the separate fresh-login-only owner path. */
export type FreshLoginTerminalTarget = Pick<
  SshOwnerClientBoundTarget,
  | "probeSshOwnerTerminalCwd"
  | "inspectTerminal"
  | "listTerminalShells"
  | "prepareSshOwnerTerminal"
  | "cancelSshOwnerTerminalReservation"
  | "openReservedSshOwnerTerminal"
  | "proofTerminalStatus"
  | "replaySshOwnerTerminal"
  | "writeSshOwnerTerminalInput"
  | "resizeSshOwnerTerminal"
  | "closeSshOwnerTerminal"
>;

/** Narrow projection used by the terminal manager when the legacy gate is closed. */
export interface FreshLoginTerminalRegistration {
  readonly freshLoginOnly: true;
  readonly handle: {
    readonly artifactPath: string;
    readonly ownerEpoch: Uint8Array;
    readonly state: () => "open" | "detached" | "dead";
    readonly target: (
      descriptor: SshOwnerTargetDescriptor,
      binding: TargetBinding,
    ) => FreshLoginTerminalTarget;
  };
  readonly descriptorFor: (targetId: string) => Promise<SshOwnerTargetDescriptor>;
  /** Mint or verify a fresh-login route before any lease operation is admitted. */
  readonly authorizeFreshLoginLease: (
    route: Pick<
      RemoteAgentOwner,
      "target" | "epoch" | "connectionId" | "resourceId" | "freshLoginOnly"
    >,
    signal: AbortSignal,
  ) => Promise<void>;
}

export type SshOwnerTerminalRegistration =
  | (SshOwnerProductionRegistration & { readonly freshLoginOnly?: false })
  | FreshLoginTerminalRegistration;

/**
 * The one live production owner, published only after the W3.7 boot sequence
 * opened admission and withdrawn on owner death or shutdown.
 *
 * Inert while `SSH_OWNER_PRODUCTION_ACTIVATION` is off: only
 * `SshOwnerProductionBootLive` registers, and it returns before booting when the
 * constant is off. Consumers read it per acquisition so a later owner death is
 * never served from a stale handle.
 *
 * @module sshOwnerProductionRegistry
 */
export interface SshOwnerProductionRegistration {
  readonly handle: Pick<
    SshOwnerProductionHandle,
    "target" | "ownerEpoch" | "opencodeV2Service" | "opencodeV2Refusal" | "state"
  > &
    // The owner binary, for durable native terminal rows (W2 T-term); fakes may omit it.
    Partial<Pick<SshOwnerProductionHandle, "artifactPath">> &
    // U24 owner-wide peer enrollment and relay; fakes may omit it.
    Partial<Pick<SshOwnerProductionHandle, "peer">> &
    // The drain's owner shutdown (cutover §d1); fakes may omit it.
    Partial<Pick<SshOwnerProductionHandle, "shutdownForDrain">> &
    // U27 step 4 / U32 proxy command approvals; fakes may omit it.
    Partial<Pick<SshOwnerProductionHandle, "proxyApprovals">> &
    // E4c: optional verbs the owner announced; fakes may omit it (no patch saves).
    Partial<Pick<SshOwnerProductionHandle, "capabilities">>;
  /**
   * Exact descriptor for a runtime target (`resolveProductionTargetDescriptor`
   * in production). Rejects with a typed `SshOwnerTargetRefusal` when the
   * target cannot be resolved; it never returns a partial descriptor.
   */
  readonly descriptorFor: (targetId: string) => Promise<SshOwnerTargetDescriptor>;
}

let current: SshOwnerProductionRegistration | undefined;
let freshLoginCurrent: FreshLoginTerminalRegistration | undefined;

export function registerFreshLoginTerminalOwner(
  registration: FreshLoginTerminalRegistration,
): () => void {
  freshLoginCurrent = registration;
  return () => {
    if (freshLoginCurrent === registration) freshLoginCurrent = undefined;
  };
}

export function readFreshLoginTerminalOwner(): FreshLoginTerminalRegistration | undefined {
  return freshLoginCurrent?.handle.state() === "open" ? freshLoginCurrent : undefined;
}

export function registerSshOwnerProductionOwner(
  registration: SshOwnerProductionRegistration,
): () => void {
  current = registration;
  return () => {
    if (current === registration) current = undefined;
  };
}

/** The live owner, or `undefined` when none is open or it is no longer open. */
export function readSshOwnerProductionOwner(): SshOwnerProductionRegistration | undefined {
  return current?.handle.state() === "open" ? current : undefined;
}

/** Terminal-only fallback; general consumers must keep using the normal registry. */
export function readSshOwnerTerminalOwner(): SshOwnerTerminalRegistration | undefined {
  return readSshOwnerProductionOwner() ?? readFreshLoginTerminalOwner();
}

let respawnSuspender: (() => Fiber.Fiber<void>) | undefined;

/** The boot layer's hook that stops owner respawn and settles a boot in flight. */
export function registerSshOwnerRespawnSuspender(suspend: () => Fiber.Fiber<void>): () => void {
  respawnSuspender = suspend;
  return () => {
    if (respawnSuspender === suspend) respawnSuspender = undefined;
  };
}

/**
 * The drain stops respawn before it shuts the owner down, so no retry can start an
 * owner after the drain step; an owner a boot in flight opens is then registered.
 */
export const suspendSshOwnerRespawn: Effect.Effect<void> = Effect.suspend(() => {
  const fiber = respawnSuspender?.();
  return fiber ? Fiber.join(fiber) : Effect.void;
});

let lostAt: number | undefined;

/** The live owner died; the boot layer is respawning or re-attaching one. */
export function noteSshOwnerProductionLost(now = Date.now()): void {
  lostAt = now;
}

/** Whether an owner was lost within `windowMs` (a respawn may still be under way). */
export function sshOwnerProductionRecentlyLost(windowMs: number, now = Date.now()): boolean {
  return lostAt !== undefined && now - lostAt <= windowMs;
}

/** Test-only reset. */
export function resetSshOwnerProductionOwnerForTest(): void {
  current = undefined;
  freshLoginCurrent = undefined;
  lostAt = undefined;
}
