import { CheckpointRef, EventId, MessageId, ProjectId, TurnId } from "@bigbud/contracts";
import { it } from "@effect/vitest";
import { Layer } from "effect";

import { SqlitePersistenceMemory } from "../../persistence/Layers/Sqlite.ts";
import { OrchestrationProjectionSnapshotQueryLive } from "./ProjectionSnapshotQuery.ts";

export const asProjectId = (value: string): ProjectId => ProjectId.make(value);
export const asTurnId = (value: string): TurnId => TurnId.make(value);
export const asMessageId = (value: string): MessageId => MessageId.make(value);
export const asEventId = (value: string): EventId => EventId.make(value);
export const asCheckpointRef = (value: string): CheckpointRef => CheckpointRef.make(value);

export const projectionSnapshotLayer = it.layer(
  OrchestrationProjectionSnapshotQueryLive.pipe(Layer.provideMerge(SqlitePersistenceMemory)),
);
