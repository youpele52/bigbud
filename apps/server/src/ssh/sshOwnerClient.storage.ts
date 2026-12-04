import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/unstable/sql/SqlClient";

import {
  hydrateSshOwnerWriter,
  rotateSshOwnerWriterAndHydrate,
} from "../persistence/Layers/SshOwnerTransitions.ts";
import { SshOwnerClientOwnerError } from "./sshOwnerClient.codec.ts";
import { installedSshOwnerWriterEpoch } from "./sshOwnerWriterEpoch.ts";

/**
 * Production reuses the epoch installed at takeover (never rotating it per target);
 * a foreign epoch fences storage. Fixture owners without a takeover keep rotating.
 */
export async function hydrateSshOwnerClientTarget(sql: SqlClient.SqlClient, targetId: string) {
  const takeoverEpoch = installedSshOwnerWriterEpoch(sql);
  const hydrated =
    takeoverEpoch === undefined
      ? await Effect.runPromise(
          sql<{ writerEpoch: string }>`
            SELECT writer_epoch AS writerEpoch FROM ssh_owner_writer WHERE singleton = 1
          `.pipe(
            Effect.flatMap(([previous]) =>
              rotateSshOwnerWriterAndHydrate(sql, previous?.writerEpoch ?? null),
            ),
          ),
        )
      : await Effect.runPromise(hydrateSshOwnerWriter(sql, takeoverEpoch));
  if (hydrated.kind !== "hydrated") throw new SshOwnerClientOwnerError("storageUnavailable");
  return {
    writerEpoch: hydrated.writerEpoch,
    seq: hydrated.sequences.find((entry) => entry.targetId === targetId)?.seq ?? 0,
    disconnected: hydrated.disconnectedTargets.some((entry) => entry.targetId === targetId),
  };
}
