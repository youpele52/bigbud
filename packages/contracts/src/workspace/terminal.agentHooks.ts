import * as Schema from "effect/Schema";

/** Providers whose hooks need an opt-in, user-owned hook file (no launch-scoped registration). */
export const TerminalAgentHookInstallProvider = Schema.Literals(["copilot", "opencode"]);
export type TerminalAgentHookInstallProvider = typeof TerminalAgentHookInstallProvider.Type;

export const TerminalAgentHookInstallInput = Schema.Struct({
  provider: TerminalAgentHookInstallProvider,
  action: Schema.Literals(["status", "install", "remove"]),
});
export type TerminalAgentHookInstallInput = typeof TerminalAgentHookInstallInput.Type;

/**
 * `foreign`: a file bigbud did not write sits at the dedicated path and is never modified.
 * `unavailable`: this server has no native hook helper.
 */
export const TerminalAgentHookInstallStatus = Schema.Struct({
  provider: TerminalAgentHookInstallProvider,
  status: Schema.Literals(["absent", "installed", "update-required", "foreign", "unavailable"]),
  path: Schema.optional(Schema.String.check(Schema.isMaxLength(4_096))),
});
export type TerminalAgentHookInstallStatus = typeof TerminalAgentHookInstallStatus.Type;

export class TerminalAgentHookInstallError extends Schema.TaggedErrorClass<TerminalAgentHookInstallError>()(
  "TerminalAgentHookInstallError",
  { message: Schema.String },
) {}

/**
 * Direct SSH hosts run hooks through a relay that the managed agent provides. `active`: hooks
 * work on new panes. `not-installed`: no managed agent on the host. `update-required`: the
 * agent is too old. `unavailable`: the relay could not start. `lost`: it stopped; the next
 * new pane starts it again.
 */
export const TerminalAgentHookRelayStatus = Schema.Struct({
  targetId: Schema.String.check(Schema.isMaxLength(4_096)),
  hostLabel: Schema.String.check(Schema.isMaxLength(1_024)),
  state: Schema.Literals([
    "active",
    "not-installed",
    "update-required",
    "unavailable",
    "lost",
    "idle",
  ]),
  atMs: Schema.Number,
});
export type TerminalAgentHookRelayStatus = typeof TerminalAgentHookRelayStatus.Type;

export const TerminalAgentHookRelayStatuses = Schema.Array(TerminalAgentHookRelayStatus);
export type TerminalAgentHookRelayStatuses = typeof TerminalAgentHookRelayStatuses.Type;
