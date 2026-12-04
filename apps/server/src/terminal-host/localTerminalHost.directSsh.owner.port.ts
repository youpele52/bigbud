import type { PtyAgentStatus, PtyProcess } from "../terminal/Services/PTY.ts";

/** Only an already-authorized product pane can request the owner's managed login terminal. */
export interface NativeDirectSshTerminalOpen {
  readonly pane: { readonly threadId: string; readonly terminalId: string };
  readonly targetId: string;
  readonly cwd: string;
  readonly cols: number;
  readonly rows: number;
  /** U16: an owner-listed `/etc/shells` path; the owner re-checks it at launch. */
  readonly shell?: string;
  /** The target relay's env file for this pane's hooks; absent: hooks are off. */
  readonly hookEnvFile?: string;
}

/**
 * One pane's registration with its target's hook relay. Its env file is owner-only on the
 * host; status is reduced and live-only. Release is idempotent.
 */
export interface NativeDirectSshHookPane {
  readonly envFile: string;
  readonly onStatus: (listener: (status: PtyAgentStatus) => void) => () => void;
  readonly release: () => void;
}

/** Opaque lease within an authenticated owner epoch and target generation. */
export interface NativeDirectSshTerminalBinding {
  readonly targetId: string;
  readonly ownerEpoch: string;
  readonly targetGeneration: string;
  readonly leaseId: string;
}

export interface NativeDirectSshTerminalAttachment {
  readonly binding: NativeDirectSshTerminalBinding;
  /** Set only for an exact, gap-free replay from byte sequence zero. */
  readonly recoveredHistoryFromStart?: true;
  /** Detach retires this observer only. The owner keeps terminal state, output and idle policy. */
  readonly process: PtyProcess & { readonly detach: () => void };
}

export interface NativeDirectSshTerminalStatus {
  readonly binding: NativeDirectSshTerminalBinding;
  /** Exited is final for this lease: the local SSH process was reaped, not the remote shell or job. */
  readonly state: "live" | "exited" | "unknown";
}

/**
 * The owner refused a new pane before anything started (no lease, no reservation, no child),
 * for example because the host already has as many terminals as allowed. Its message is
 * already user-facing; the pane is not reserved.
 */
export class NativeDirectSshTerminalRefusedError extends Error {
  /** A value-free code for logic and logs (`sshTerminalLimit`, `sshOwnerUnavailable`). */
  constructor(
    readonly code: string,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

export interface NativeDirectSshTerminalOwner {
  /** No child may start here. Prepare a unique lease bound to this intent; unused grants expire. */
  readonly prepareOpen: (
    input: NativeDirectSshTerminalOpen,
    signal: AbortSignal,
  ) => Promise<NativeDirectSshTerminalBinding>;
  /** The sole spawn operation; the backend has already recorded the exact lease durably. */
  readonly open: (
    input: NativeDirectSshTerminalOpen,
    binding: NativeDirectSshTerminalBinding,
    signal: AbortSignal,
  ) => Promise<NativeDirectSshTerminalAttachment>;
  /** Lookup/attach only, with a bounded cold snapshot; no create or reconnect to the host. */
  readonly reattach: (
    binding: NativeDirectSshTerminalBinding,
    signal: AbortSignal,
  ) => Promise<NativeDirectSshTerminalAttachment>;
  readonly status: (
    binding: NativeDirectSshTerminalBinding,
    signal: AbortSignal,
  ) => Promise<NativeDirectSshTerminalStatus>;
  /** Confirmed exit must fence a delayed Open of this lease, not merely find its PTY absent. */
  readonly close: (
    binding: NativeDirectSshTerminalBinding,
    signal: AbortSignal,
  ) => Promise<NativeDirectSshTerminalStatus>;
}
