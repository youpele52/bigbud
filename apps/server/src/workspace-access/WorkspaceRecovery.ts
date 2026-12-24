import { publicationRecovery, publicationRetirement } from "./WorkspacePublication.recovery.ts";
import { WorkspaceTaskAccess } from "./WorkspaceTaskAccess.ts";
import { WorkspaceDestinationResolver } from "./WorkspaceDestinationResolver.ts";
import { LocalWorkspaceAgent } from "../workspace-runtime/Services/LocalWorkspaceAgent.ts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Cause from "effect/Cause";
import * as Schedule from "effect/Schedule";
import * as SqlClient from "effect/sql/SqlClient";
import { recoverWorkspaceCopies } from "../transfer/WorkspaceTransfer.copyReplay.ts";
import { makeWorkspaceWorkerRecovery } from "./WorkspaceWorker.recovery.ts";

// Recovery is independent of the client turn-start queue. No lane is allowed
// to synthesize or resubmit a previous user message or resume a provider turn.
function guarded<A, E>(name: string, pass: Effect.Effect<A, E>) {
  return pass.pipe(
    Effect.asVoid,
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning(`Workspace ${name} reconciliation deferred.`),
    ),
  );
}
export function workspaceRecoveryPasses(
  sql: SqlClient.SqlClient,
  worker: { readonly run: Effect.Effect<unknown, unknown> },
  ownerStatus?: Effect.Effect<unknown, unknown>,
  retire?: Effect.Effect<unknown, unknown>,
) {
  const copies = guarded("copy receipt", recoverWorkspaceCopies(sql));
  const workers = guarded("worker outbox", worker.run);
  return {
    // Complete the first SQLite-only pass before reporting startup complete. Worker
    // reconciliation may involve I/O; give it a scoped lane independent of sends.
    start: Effect.gen(function* () {
      yield* copies;
      if (retire)
        yield* Effect.forkScoped(
          guarded("publication retirement", retire).pipe(
            Effect.repeat(Schedule.spaced("5 seconds")),
          ),
        );
      if (ownerStatus)
        yield* Effect.forkScoped(
          guarded("owner publication", ownerStatus).pipe(
            Effect.repeat(Schedule.spaced("30 seconds")),
          ),
        );
      yield* Effect.forkScoped(workers.pipe(Effect.repeat(Schedule.spaced("30 seconds"))));
      yield* Effect.forkScoped(copies.pipe(Effect.delay("30 seconds"), Effect.forever));
    }),
  };
}
export class WorkspaceRecovery extends Context.Service<
  WorkspaceRecovery,
  ReturnType<typeof workspaceRecoveryPasses>
>()("@bigbud/server/workspace-access/WorkspaceRecovery") {}
export const WorkspaceRecoveryLive = Layer.effect(
  WorkspaceRecovery,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const services = {
      access: yield* WorkspaceTaskAccess,
      resolver: yield* WorkspaceDestinationResolver,
      agent: yield* LocalWorkspaceAgent,
    };
    return workspaceRecoveryPasses(
      sql,
      yield* makeWorkspaceWorkerRecovery,
      publicationRecovery(sql, services),
      publicationRetirement(sql, services),
    );
  }),
);
