import { Effect, Layer } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import { isRemoteAgentExecutionTarget } from "../../remote-agent/remoteAgentDefault.ts";
import { makeRemoteAgentMaintenance } from "../../remote-agent/remoteAgentInstall.maintenance.ts";
import { composeProductionInstalledStartups } from "../../remote-agent/remoteAgentComposition.installedStartup.production.ts";
import { remoteAgentOwnerSelection } from "../../remote-agent/remoteAgentControl.selection.ts";
import {
  configureRemoteAgentOwners,
  parseRemoteAgentOwner,
  parseRemoteAgentBinding,
  type RemoteAgentOwnerStore,
} from "../../remote-agent/remoteAgentOwners.ts";
import { makeRemoteAgentOwnerInventory } from "./RemoteAgentRuntimeBindings.inventory.ts";
import { makeRemoteAgentRuntimeReservations } from "./RemoteAgentRuntimeBindings.reservation.ts";
import { configureRemoteAgentRestartStore } from "../../remote-agent/remoteAgentRestart.store.ts";
import type {
  RemoteAgentRestartRecord,
  RemoteAgentRestartStore,
} from "../../remote-agent/remoteAgentRestart.types.ts";
import { validateRemoteAgentRuntime } from "../../remote-agent/remoteAgentRuntime.ts";
import { RemoteAgentRuntimeOwners } from "./RemoteAgentRuntimeBindings.service.ts";

const MAX_INACTIVE_BINDINGS = 16;
const MAX_RESTART_REQUESTS = 64;

export const makeRemoteAgentRuntimeBindings = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const reservations = yield* makeRemoteAgentRuntimeReservations;
  yield* sql`PRAGMA synchronous = FULL`;
  const run = Effect.runPromiseWith(yield* Effect.context<SqlClient.SqlClient>());
  const read = async (key: string) => {
    const rows = await run(
      sql<{
        route_json: string;
        revision: number;
      }>`SELECT route_json, revision FROM remote_agent_runtime_owners WHERE owner_key = ${key}`,
    );
    const row = rows[0];
    return row
      ? { owner: parseRemoteAgentOwner(row.route_json), revision: row.revision }
      : undefined;
  };
  const inventory = yield* makeRemoteAgentOwnerInventory();
  return {
    getBinding: async (target) => {
      const rows = await run(
        sql<{
          binding_json: string;
        }>`SELECT binding.binding_json FROM remote_agent_target_admissions AS selected JOIN remote_agent_connection_bindings AS binding ON binding.target_id = selected.target_id AND binding.connection_id = selected.connection_id WHERE selected.target_id = ${target}`,
      );
      return rows[0] ? parseRemoteAgentBinding(rows[0].binding_json) : undefined;
    },
    bindConnection: async (target, connectionId, binding) => {
      const text = JSON.stringify(
        parseRemoteAgentBinding(JSON.stringify({ ...binding, connectionId })),
      );
      await run(
        sql.withTransaction(
          Effect.gen(function* () {
            yield* sql`INSERT INTO remote_agent_connection_bindings (target_id, connection_id, binding_json) VALUES (${target}, ${connectionId}, ${text}) ON CONFLICT(target_id, connection_id) DO NOTHING`;
            const rows = yield* sql<{
              binding_json: string;
            }>`SELECT binding_json FROM remote_agent_connection_bindings WHERE target_id = ${target} AND connection_id = ${connectionId}`;
            if (rows[0]?.binding_json !== text)
              return yield* Effect.die(new Error("Logical connection identity conflict."));
            yield* sql`INSERT INTO remote_agent_target_admissions (target_id, connection_id) VALUES (${target}, ${connectionId}) ON CONFLICT(target_id) DO UPDATE SET connection_id = excluded.connection_id`;
            yield* sql`DELETE FROM remote_agent_connection_bindings WHERE target_id = ${target} AND connection_id <> ${connectionId} AND rowid NOT IN (SELECT rowid FROM remote_agent_connection_bindings WHERE target_id = ${target} AND connection_id <> ${connectionId} ORDER BY rowid DESC LIMIT ${MAX_INACTIVE_BINDINGS})`;
          }),
        ),
      );
    },
    forgetTarget: async (target) => {
      await run(
        sql.withTransaction(
          Effect.gen(function* () {
            yield* sql`DELETE FROM remote_agent_target_admissions WHERE target_id = ${target}`;
            // The removed runtimes are proven gone; a binding still named by a non-terminal
            // owner stays so that owner's history keeps resolving.
            yield* sql`DELETE FROM remote_agent_connection_bindings WHERE target_id = ${target} AND connection_id NOT IN (SELECT json_extract(route_json, '$.connectionId') FROM remote_agent_runtime_owners WHERE json_extract(route_json, '$.target') = ${target} AND json_extract(route_json, '$.state') <> 'terminal' AND json_extract(route_json, '$.connectionId') IS NOT NULL)`;
          }),
        ),
      );
    },
    hasDurableReferences: async (target, connectionId) => {
      const rows = await run(
        sql<{
          count: number;
        }>`SELECT COUNT(*) AS count FROM remote_agent_runtime_owners WHERE json_extract(route_json, '$.target') = ${target} AND json_extract(route_json, '$.connectionId') = ${connectionId} AND json_extract(route_json, '$.state') <> 'terminal' UNION ALL SELECT COUNT(*) AS count FROM remote_agent_target_admissions WHERE target_id = ${target} AND connection_id = ${connectionId}`,
      );
      return rows.some((row) => Number(row.count) > 0);
    },
    listConnectionIds: async (target) => {
      const rows = await run(
        sql<{
          connection_id: string;
        }>`SELECT connection_id FROM remote_agent_connection_bindings WHERE target_id = ${target}`,
      );
      return rows.map((row) => row.connection_id);
    },
    get: async (key) => (await read(key))?.owner,
    ...reservations,
    update: async (key, transition, expectedTarget?: string) => {
      for (let attempt = 0; attempt < 8; attempt++) {
        const row = await read(key);
        if (!row) throw new Error("Durable owner is missing; dispatch is forbidden.");
        if (expectedTarget !== undefined && row.owner.target !== expectedTarget)
          throw new Error("Owner update belongs to another target.");
        const next = parseRemoteAgentOwner(JSON.stringify(transition(row.owner)));
        if (
          next.ownerKey !== key ||
          next.resourceId !== row.owner.resourceId ||
          next.terminalCwd !== row.owner.terminalCwd ||
          next.target !== row.owner.target ||
          next.epoch !== row.owner.epoch ||
          next.connectionId !== row.owner.connectionId ||
          next.controllerId !== row.owner.controllerId ||
          next.controllerPid !== row.owner.controllerPid ||
          (row.owner.helperPid !== undefined && next.helperPid !== row.owner.helperPid) ||
          next.controllerStartedAt !== row.owner.controllerStartedAt ||
          next.invocationId !== row.owner.invocationId ||
          next.outputSequence < row.owner.outputSequence ||
          next.nextInputSequence < row.owner.nextInputSequence ||
          next.inputAcknowledged < row.owner.inputAcknowledged ||
          (row.owner.state === "terminal" && next.state !== "terminal") ||
          JSON.stringify(next.runtime) !== JSON.stringify(row.owner.runtime) ||
          next.digest !== row.owner.digest
        )
          throw new Error("A durable owner cannot change runtime or wire identity.");
        const result = await run(
          sql`UPDATE remote_agent_runtime_owners SET route_json = ${JSON.stringify(next)}, revision = revision + 1 WHERE owner_key = ${key} AND revision = ${row.revision} AND (${expectedTarget ?? null} IS NULL OR json_extract(route_json, '$.target') = ${expectedTarget ?? null}) RETURNING revision`,
        );
        if (result.length) {
          if (next.state === "terminal") await inventory.pruneTerminal(expectedTarget);
          return next;
        }
      }
      throw new Error("Owner update contention exceeded retry budget.");
    },
    referencedBuildIds: async (target) => {
      const owners = await run(
        sql<{
          build_id: string;
        }>`SELECT json_extract(route_json, '$.runtime.version') || ':' || json_extract(route_json, '$.runtime.sha256') || ':' || json_extract(route_json, '$.runtime.targetTriple') || CASE WHEN json_extract(route_json, '$.runtime.origin') = 'legacy-external' THEN ':legacy' ELSE '' END AS build_id FROM remote_agent_runtime_owners WHERE json_extract(route_json, '$.target') = ${target} AND json_extract(route_json, '$.state') <> 'terminal'`,
      );
      const selected = await run(
        sql<{
          binding_json: string;
        }>`SELECT binding.binding_json FROM remote_agent_target_admissions AS selected JOIN remote_agent_connection_bindings AS binding ON binding.target_id = selected.target_id AND binding.connection_id = selected.connection_id WHERE selected.target_id = ${target}`,
      );
      return new Set([
        ...owners.map((row) => row.build_id),
        ...selected.map((row) => {
          const binding = parseRemoteAgentBinding(row.binding_json);
          return `${binding.runtime.version}:${binding.runtime.sha256}:${binding.runtime.targetTriple}${binding.runtime.origin === "legacy-external" ? ":legacy" : ""}`;
        }),
      ]);
    },
    knownTargets: async () => {
      const targets = await run(sql<{ target_id: string }>`
        SELECT target_id FROM remote_agent_target_admissions
        ORDER BY target_id LIMIT 128
      `);
      return targets.map((target) => target.target_id);
    },
    reconcileRuntime: async (target, generation, epoch) => {
      await run(
        sql`UPDATE remote_agent_runtime_owners
            SET route_json = json_set(route_json, '$.state', 'outcome-unknown', '$.interruptionReason', 'restart') , revision = revision + 1
            WHERE json_extract(route_json, '$.target') = ${target}
              AND json_extract(route_json, '$.runtime.generation') = ${generation}
              AND json_extract(route_json, '$.epoch') = ${epoch}
              AND json_extract(route_json, '$.state') <> 'terminal'`,
      );
    },
    ...inventory,
  } satisfies RemoteAgentOwnerStore;
});

export const RemoteAgentRuntimeOwnersLive = Layer.effect(
  RemoteAgentRuntimeOwners,
  makeRemoteAgentRuntimeBindings,
);

export const makeRemoteAgentRestartStore = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const run = Effect.runPromiseWith(yield* Effect.context<SqlClient.SqlClient>());
  const decode = (row: {
    request_id: string;
    project_id: string;
    target_id: string;
    route_json: string;
    phase: RemoteAgentRestartRecord["phase"];
    revision: number;
  }): RemoteAgentRestartRecord => {
    const route = JSON.parse(row.route_json) as Omit<
      RemoteAgentRestartRecord,
      "requestId" | "projectId" | "target" | "phase"
    >;
    return {
      requestId: row.request_id,
      ...(route.canonicalRequestId ? { canonicalRequestId: route.canonicalRequestId } : {}),
      projectId: row.project_id,
      target: row.target_id,
      phase: row.phase,
      runtime: validateRemoteAgentRuntime(route.runtime),
      oldEpoch: route.oldEpoch,
      ...(route.replacementEpoch ? { replacementEpoch: route.replacementEpoch } : {}),
      message: route.message,
      revision: row.revision,
    };
  };
  const getDirect = async (requestId: string): Promise<RemoteAgentRestartRecord | undefined> => {
    const rows = await run(
      sql<{
        request_id: string;
        project_id: string;
        target_id: string;
        route_json: string;
        phase: RemoteAgentRestartRecord["phase"];
        revision: number;
      }>`SELECT request_id, project_id, target_id, route_json, phase, revision FROM remote_agent_restart_requests WHERE request_id = ${requestId}`,
    );
    return rows[0] ? decode(rows[0]) : undefined;
  };
  const store: RemoteAgentRestartStore = {
    get: async (requestId) => {
      let record = await getDirect(requestId);
      const visited = new Set<string>();
      while (record?.canonicalRequestId && !visited.has(record.requestId)) {
        visited.add(record.requestId);
        record = await getDirect(record.canonicalRequestId);
      }
      return record;
    },
    put: async (record) => {
      const route = JSON.stringify({ ...record, revision: 0 });
      const inserted = await run(
        sql<{
          request_id: string;
        }>`INSERT INTO remote_agent_restart_requests (request_id, project_id, target_id, route_json, phase, revision, updated_at)
          SELECT ${record.requestId}, ${record.projectId}, ${record.target}, ${route}, ${record.phase}, 0, ${Date.now()}
          WHERE (SELECT COUNT(*) FROM remote_agent_restart_requests) < ${MAX_RESTART_REQUESTS}
          ON CONFLICT(request_id) DO NOTHING RETURNING request_id`,
      );
      if (inserted.length || (await store.get(record.requestId))) return;
      const evictable = await run(
        sql<{ request_id: string }>`SELECT request_id FROM remote_agent_restart_requests
            WHERE phase IN ('ready', 'failed', 'unknown')
            ORDER BY updated_at ASC LIMIT 1`,
      );
      if (!evictable.length)
        throw new Error("Remote restart request capacity is exhausted by active operations.");
      await run(
        sql`DELETE FROM remote_agent_restart_requests WHERE request_id = ${evictable[0]!.request_id}`,
      );
      const retry = await run(
        sql<{
          request_id: string;
        }>`INSERT INTO remote_agent_restart_requests (request_id, project_id, target_id, route_json, phase, revision, updated_at)
          SELECT ${record.requestId}, ${record.projectId}, ${record.target}, ${route}, ${record.phase}, 0, ${Date.now()}
          WHERE (SELECT COUNT(*) FROM remote_agent_restart_requests) < ${MAX_RESTART_REQUESTS}
          ON CONFLICT(request_id) DO NOTHING RETURNING request_id`,
      );
      if (!retry.length && !(await store.get(record.requestId)))
        throw new Error("Remote restart request capacity changed during reservation.");
    },
    update: async (requestId, transition) => {
      // A restart can be observed by the request handler and the reload/status
      // path at the same time. Retry the bounded CAS rather than turning a
      // harmless observer race into an uncertain destructive operation.
      for (let attempt = 0; attempt < 8; attempt += 1) {
        const current = await store.get(requestId);
        if (!current) throw new Error("Remote restart request is missing.");
        const next = { ...transition(current), revision: (current.revision ?? 0) + 1 };
        const result = await run(
          sql`UPDATE remote_agent_restart_requests SET route_json = ${JSON.stringify(next)}, phase = ${next.phase}, revision = ${next.revision}, updated_at = ${Date.now()} WHERE request_id = ${requestId} AND revision = ${current.revision ?? 0} RETURNING request_id`,
        );
        if (result.length) return next;
      }
      throw new Error("Remote restart transition lost repeated compare-and-set races.");
    },
    findActive: async (runtime, projectId) => {
      const rows = await run(
        sql<{
          request_id: string;
          project_id: string;
          target_id: string;
          route_json: string;
          phase: RemoteAgentRestartRecord["phase"];
          revision: number;
        }>`SELECT request_id, project_id, target_id, route_json, phase, revision
           FROM remote_agent_restart_requests
           WHERE json_extract(route_json, '$.runtime.generation') = ${runtime.generation}
             AND project_id = ${projectId}
             AND phase NOT IN ('ready', 'failed', 'unknown')
           ORDER BY updated_at DESC LIMIT 1`,
      );
      return rows[0] ? decode(rows[0]) : undefined;
    },
  };
  configureRemoteAgentRestartStore(store);
  return store;
});

export const RemoteAgentRuntimeBindingsLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const store = yield* RemoteAgentRuntimeOwners;
    yield* makeRemoteAgentRestartStore;
    const sql = yield* SqlClient.SqlClient;
    const checks = [
      {
        read: (cursor: string) =>
          sql<{
            key: string;
            json: string;
          }>`SELECT owner_key AS key, route_json AS json FROM remote_agent_runtime_owners WHERE owner_key > ${cursor} AND json_extract(route_json, '$.state') <> 'terminal' ORDER BY owner_key LIMIT 250`,
        decode: parseRemoteAgentOwner,
      },
      {
        read: (cursor: string) =>
          sql<{
            key: string;
            json: string;
          }>`SELECT CAST(rowid AS TEXT) AS key, binding_json AS json FROM remote_agent_connection_bindings WHERE rowid > CAST(${cursor || "0"} AS INTEGER) ORDER BY rowid LIMIT 250`,
        decode: parseRemoteAgentBinding,
      },
    ];
    for (const check of checks) {
      let cursor = "";
      while (true) {
        const rows = yield* check.read(cursor);
        for (const row of rows) check.decode(row.json);
        const last = rows.at(-1);
        if (!last) break;
        cursor = last.key;
      }
    }
    configureRemoteAgentOwners(store);
    // U25 decision (a): observe and compose each target's installed agent from its locally
    // bound runtime and epoch. Boot never waits for a host. The background wait is scoped to
    // this layer: shutdown (or a committed drain) interrupts it and aborts its owner poll, so
    // it never outlives the backend.
    const selection = remoteAgentOwnerSelection();
    yield* Effect.forkScoped(
      Effect.promise((signal) =>
        composeProductionInstalledStartups({ selection, owners: store, signal }).catch(
          () => undefined,
        ),
      ),
    );
    yield* Effect.promise(() => store.pruneTerminal?.().then(() => undefined) ?? Promise.resolve());
    const maintenance = yield* makeRemoteAgentMaintenance;
    const targets = yield* sql<{
      target_id: string;
    }>`SELECT DISTINCT target_id FROM remote_agent_target_admissions LIMIT 128`;
    for (const target of targets) {
      yield* sql`DELETE FROM remote_agent_connection_bindings WHERE target_id = ${target.target_id} AND connection_id <> (SELECT connection_id FROM remote_agent_target_admissions WHERE target_id = ${target.target_id}) AND rowid NOT IN (SELECT rowid FROM remote_agent_connection_bindings WHERE target_id = ${target.target_id} AND connection_id <> (SELECT connection_id FROM remote_agent_target_admissions WHERE target_id = ${target.target_id}) ORDER BY rowid DESC LIMIT ${MAX_INACTIVE_BINDINGS})`;
      // This maintenance owner uses SSH control; local authority admissions remain durable.
      if (isRemoteAgentExecutionTarget(target.target_id)) maintenance.schedule(target.target_id);
    }
  }),
).pipe(Layer.provide(RemoteAgentRuntimeOwnersLive));
