/**
 * Commands that set a thread's provider-mode selection (provider-native modes plan).
 *
 * Clients send only the selection. The server validates it against the provider's
 * published groups before dispatch and fills in the two derived legacy values, so the
 * decider stays pure and replay never depends on later changes to the groups.
 *
 * @module orchestration.commands.providerModes
 */
import { Schema } from "effect";

import { CommandId, IsoDateTime, NonNegativeInt, ThreadId } from "../core/baseSchemas";
import { ProviderInteractionMode, RuntimeMode } from "./orchestration.provider";
import { ProviderModeSelection } from "./orchestration.providerModes";

export const ClientThreadProviderModesSetCommand = Schema.Struct({
  type: Schema.Literal("thread.provider-modes.set"),
  commandId: CommandId,
  threadId: ThreadId,
  selection: ProviderModeSelection,
  createdAt: IsoDateTime,
});
export type ClientThreadProviderModesSetCommand = typeof ClientThreadProviderModesSetCommand.Type;

export const ThreadProviderModesSetCommand = Schema.Struct({
  type: Schema.Literal("thread.provider-modes.set"),
  commandId: CommandId,
  threadId: ThreadId,
  selection: ProviderModeSelection,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
  /**
   * Reserved for in-session raises: the requested selection while the provider has not
   * yet confirmed it. Absent in Phase 2, where no group applies in-session.
   */
  pendingSelection: Schema.optional(Schema.NullOr(ProviderModeSelection)),
  createdAt: IsoDateTime,
});
export type ThreadProviderModesSetCommand = typeof ThreadProviderModesSetCommand.Type;

/** Internal compare-and-set: only the adapter may promote a pending selection. */
export const ThreadProviderModesConfirmCommand = Schema.Struct({
  type: Schema.Literal("thread.provider-modes.confirm"),
  commandId: CommandId,
  threadId: ThreadId,
  expected: ProviderModeSelection,
  /** Null is reserved for cancelling a pending request back to its previous selection. */
  expectedSessionEpoch: Schema.NullOr(NonNegativeInt),
  selection: ProviderModeSelection,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
  createdAt: IsoDateTime,
});
