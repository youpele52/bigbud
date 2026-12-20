import * as NodeServices from "@effect/platform-node/NodeServices";
import { Context, Effect, Layer, ManagedRuntime } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import {
  orchestrationTestLayer,
  withDatabase,
} from "./orchestration/Layers/OrchestrationEngine.test.runtime.ts";
import { OrchestrationEngineService } from "./orchestration/Services/OrchestrationEngine.ts";
import {
  getThreadOrchestrationToolDispatcher,
  setThreadOrchestrationToolDispatcher,
} from "./orchestration-tools/ThreadOrchestrationToolDispatcher.ts";
import { makeSqlitePersistenceLive } from "./persistence/Layers/Sqlite.ts";
import { ProjectionKanbanRepository } from "./persistence/Services/ProjectionKanban.ts";
import { ProjectionNoteRepository } from "./persistence/Services/ProjectionNotes.ts";
import { ProjectionPersistenceLayerLive } from "./server.coreLayers.ts";
import { withEngineWorkspaceStores } from "./server.engineWorkspaceStores.ts";
import { ServerConfig } from "./startup/config.ts";

const buildEngine = async (dbPath: string, bindStores: boolean) => {
  const engine = orchestrationTestLayer(process.cwd());
  const runtime = ManagedRuntime.make(
    (bindStores ? withEngineWorkspaceStores(engine) : engine).pipe(
      Layer.provide(ServerConfig.layerTest(process.cwd(), process.cwd())),
      Layer.provideMerge(makeSqlitePersistenceLive(dbPath).pipe(Layer.provide(NodeServices.layer))),
      Layer.provideMerge(NodeServices.layer),
    ),
  );
  try {
    await runtime.runPromise(Effect.service(OrchestrationEngineService));
    return getThreadOrchestrationToolDispatcher();
  } finally {
    await runtime.dispose();
  }
};

describe("withEngineWorkspaceStores", () => {
  afterEach(() => setThreadOrchestrationToolDispatcher(null));

  it("registers workspace tools when the engine is built before projection persistence", async () => {
    await withDatabase("bigbud-engine-workspace-", async (dbPath) => {
      const dispatcher = await buildEngine(dbPath, true);
      expect(dispatcher?.workspace).toBeTypeOf("function");
    });
  });

  it("leaves workspace tools unregistered without bound stores", async () => {
    await withDatabase("bigbud-engine-workspace-bare-", async (dbPath) => {
      const dispatcher = await buildEngine(dbPath, false);
      expect(dispatcher).not.toBeNull();
      expect(dispatcher?.workspace).toBeUndefined();
    });
  });

  it("shares one repository instance between engine-bound stores and projection persistence", async () => {
    await withDatabase("bigbud-engine-workspace-shared-", async (dbPath) => {
      // Stands in for the engine: captures the stores provided by withEngineWorkspaceStores.
      class EngineStoresProbe extends Context.Service<
        EngineStoresProbe,
        { readonly notes: unknown; readonly kanban: unknown }
      >()("test/EngineStoresProbe") {}
      const probe = Layer.effect(
        EngineStoresProbe,
        Effect.gen(function* () {
          return {
            notes: yield* ProjectionNoteRepository,
            kanban: yield* ProjectionKanbanRepository,
          };
        }),
      );
      const runtime = ManagedRuntime.make(
        Layer.mergeAll(withEngineWorkspaceStores(probe), ProjectionPersistenceLayerLive).pipe(
          Layer.provide(ServerConfig.layerTest(process.cwd(), process.cwd())),
          Layer.provideMerge(
            makeSqlitePersistenceLive(dbPath).pipe(Layer.provide(NodeServices.layer)),
          ),
          Layer.provideMerge(NodeServices.layer),
        ),
      );
      try {
        const [engineStores, notes, kanban] = await runtime.runPromise(
          Effect.all([EngineStoresProbe, ProjectionNoteRepository, ProjectionKanbanRepository]),
        );
        expect(engineStores.notes).toBe(notes);
        expect(engineStores.kanban).toBe(kanban);
      } finally {
        await runtime.dispose();
      }
    });
  });
});
