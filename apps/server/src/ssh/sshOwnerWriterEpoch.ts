import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/unstable/sql/SqlClient";

import { rotateSshOwnerWriterAndHydrate } from "../persistence/Layers/SshOwnerTransitions.ts";

/**
 * Build B installs its `ssh_owner_writer` epoch at takeover (cutover §c, under
 * `backend.lock`, before SSH admission opens), so takeover, admission and every
 * later target request share one epoch. The install is a compare-and-swap from the
 * epoch actually read; a concurrent writer that changed it fails the takeover and
 * admission stays closed.
 *
 * @module sshOwnerWriterEpoch
 */

const installed = new WeakMap<SqlClient.SqlClient, string>();

export class SshOwnerWriterTakeoverError extends Error {
  constructor() {
    super("Another writer changed the SSH owner writer epoch during takeover.");
    this.name = "SshOwnerWriterTakeoverError";
  }
}

export const installSshOwnerWriterEpoch = Effect.fn("installSshOwnerWriterEpoch")(function* (
  sql: SqlClient.SqlClient,
) {
  const [previous] = yield* sql<{ readonly writerEpoch: string }>`
    SELECT writer_epoch AS writerEpoch FROM ssh_owner_writer WHERE singleton = 1
  `;
  const hydrated = yield* rotateSshOwnerWriterAndHydrate(sql, previous?.writerEpoch ?? null);
  if (hydrated.kind !== "hydrated") return yield* Effect.fail(new SshOwnerWriterTakeoverError());
  installed.set(sql, hydrated.writerEpoch);
  return hydrated;
});

/** The epoch this process installed at takeover on `sql`, if any. */
export const installedSshOwnerWriterEpoch = (sql: SqlClient.SqlClient) => installed.get(sql);
