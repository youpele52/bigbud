/**
 * Child access sync reactor (child-access-follows-parent plan, step 5).
 *
 * Subscribes to domain events and keeps every following child's access in step with its
 * parent, then runs the one-time reconcile of children that existed before this feature and
 * re-syncs following children that drifted while the server was down (deferred busy children).
 * Disabling this layer stops syncing; the follow flags and events stay valid (rollback).
 *
 * @module ChildAccessSyncReactor
 */
import { Effect, Layer, Ref, Stream } from "effect";
import * as SqlClient from "effect/sql/SqlClient";

import { ProviderRegistry } from "../../provider/Services/ProviderRegistry.ts";
import {
  ChildAccessSyncReactor,
  type ChildAccessSyncReactorShape,
} from "../Services/ChildAccessSyncReactor.ts";
import { OrchestrationEngineService } from "../Services/OrchestrationEngine.ts";
import { makeChildAccessSyncHandler } from "./ChildAccessSyncReactor.events.ts";
import {
  prepareReconcileGate,
  runExistingChildrenReconcile,
} from "./ChildAccessSyncReactor.reconcile.ts";
import { resyncDivergedChildren } from "./ChildAccessSyncReactor.resync.ts";

const makeChildAccessSyncReactor = Effect.gen(function* () {
  const engine = yield* OrchestrationEngineService;
  const sql = yield* SqlClient.SqlClient;
  const registry = yield* Effect.serviceOption(ProviderRegistry);
  const deps = { engine, sql, registry };
  const handler = makeChildAccessSyncHandler(deps);
  const started = yield* Ref.make(false);

  const start: ChildAccessSyncReactorShape["start"] = Effect.fn("ChildAccessSyncReactor.start")(
    function* () {
      if (!(yield* Ref.modify(started, (value) => [!value, true]))) return;
      // Before any event is handled: unclassified children must not be synced (`.gate.ts`).
      yield* prepareReconcileGate({ sql, handler });
      yield* Effect.forkScoped(
        Stream.runForEach(engine.streamDomainEvents, (event) =>
          handler.handleEvent(event).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("child access sync failed", {
                eventType: event.type,
                cause: String(cause),
              }),
            ),
          ),
        ),
      );
      yield* Effect.forkScoped(
        runExistingChildrenReconcile({ ...deps, handler }).pipe(
          Effect.andThen(resyncDivergedChildren({ ...deps, handler })),
        ),
      );
    },
  );
  return { start } satisfies ChildAccessSyncReactorShape;
});

export const ChildAccessSyncReactorLive = Layer.effect(
  ChildAccessSyncReactor,
  makeChildAccessSyncReactor,
);
