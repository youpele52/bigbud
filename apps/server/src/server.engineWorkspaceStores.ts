import { Layer } from "effect";

import { ProjectionKanbanRepositoryLive } from "./persistence/Layers/ProjectionKanban";
import { ProjectionNoteRepositoryLive } from "./persistence/Layers/ProjectionNotes";

/**
 * Bind note and kanban stores at engine construction. The engine reads them optionally, so a
 * consumer that builds (and memoizes) the engine before projection persistence would otherwise
 * install the tool dispatcher without workspace tools. These are the same layer references as
 * `ProjectionPersistenceLayerLive`, so the runtime shares one memoized instance of each store.
 */
export const withEngineWorkspaceStores = <A, E, R>(engine: Layer.Layer<A, E, R>) =>
  engine.pipe(
    Layer.provide(Layer.mergeAll(ProjectionNoteRepositoryLive, ProjectionKanbanRepositoryLive)),
  );
