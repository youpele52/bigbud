import * as Schema from "effect/Schema";
import { NonNegativeInt, ProjectId, TrimmedNonEmptyString } from "../core/baseSchemas";
import { TerminalThreadInput } from "./terminal";

/**
 * Direct SSH/WSL shell ownership records retained for one thread. Such a record blocks the
 * thread's deletion because its remote shell may still be running and cannot be verified.
 */
export const TerminalRetainedShellOwnersInput = TerminalThreadInput;
export type TerminalRetainedShellOwnersInput = typeof TerminalRetainedShellOwnersInput.Type;

export const TerminalRetainedShellOwners = Schema.Struct({
  /** Hosts whose shells may still be running, for the user's confirmation. */
  hosts: Schema.Array(TrimmedNonEmptyString),
  count: NonNegativeInt,
  /**
   * Records left by the retired exact SSH/WSL shell launcher. No bigbud code can verify or stop
   * their shells, so Forget is the only way past them. Absent from older servers.
   */
  legacyCount: Schema.optional(NonNegativeInt),
});
export type TerminalRetainedShellOwners = typeof TerminalRetainedShellOwners.Type;

export const TerminalForgetRetainedShellOwnersResult = Schema.Struct({
  forgotten: NonNegativeInt,
});
export type TerminalForgetRetainedShellOwnersResult =
  typeof TerminalForgetRetainedShellOwnersResult.Type;

/** The same records across every live thread of a project, for removing the whole project. */
export const TerminalProjectShellOwnersInput = Schema.Struct({ projectId: ProjectId });
export type TerminalProjectShellOwnersInput = typeof TerminalProjectShellOwnersInput.Type;

export const TerminalProjectRetainedShellOwners = Schema.Struct({
  ...TerminalRetainedShellOwners.fields,
  /** Threads holding at least one record. */
  threadCount: NonNegativeInt,
});
export type TerminalProjectRetainedShellOwners = typeof TerminalProjectRetainedShellOwners.Type;
