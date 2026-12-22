/**
 * Event recording a thread's provider-mode selection with its derived legacy values.
 *
 * @module orchestration.events.providerModes
 */
import { Schema } from "effect";

import { IsoDateTime, ThreadId } from "../core/baseSchemas";
import { ProviderInteractionMode, RuntimeMode } from "./orchestration.provider";
import { ThreadAccessSource } from "./orchestration.access";
import { ProviderModeSelection } from "./orchestration.providerModes";

export const ThreadProviderModesSetPayload = Schema.Struct({
  threadId: ThreadId,
  selection: ProviderModeSelection,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
  pendingSelection: Schema.optional(Schema.NullOr(ProviderModeSelection)),
  /** Absent on older events and on threads without a parent. */
  accessSource: Schema.optional(ThreadAccessSource),
  updatedAt: IsoDateTime,
});
export type ThreadProviderModesSetPayload = typeof ThreadProviderModesSetPayload.Type;
