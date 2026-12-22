import * as Effect from "effect/Effect";
import type { SqlClient } from "effect/sql/SqlClient";
import { fingerprint } from "./inventory.ts";

/** An update command the user typed. */
export interface OwnCommand {
  readonly id: string;
  readonly name: string;
  readonly command: string;
  /** The program a tool the user added starts with, to read its version. */
  readonly program: string | null;
  readonly website: string | null;
}

const addedPrefix = "custom:";
export const addedToolId = (key: string) => `${addedPrefix}${key}`;
/** A tool the user added, as opposed to one bigbud lists by itself. */
export const isAddedTool = (id: string) => id.startsWith(addedPrefix);

/** Consent belongs to the exact command: any edit asks for it again. */
export const commandFingerprint = (id: string, command: string) =>
  fingerprint(id, "own-command", command);

export function ownCommandStore(sql: SqlClient) {
  const columns = sql.literal("id,name,command,program,website");
  const list = sql<OwnCommand>`SELECT ${columns} FROM maintenance_commands ORDER BY created,rowid`;
  const load = (id: string) =>
    sql<OwnCommand>`SELECT ${columns} FROM maintenance_commands WHERE id=${id}`.pipe(
      Effect.map(([row]) => row),
    );
  const save = ({ id, name, command, program, website }: OwnCommand, now: number) =>
    sql`INSERT INTO maintenance_commands(id,name,command,program,website,created,updated)
      VALUES(${id},${name},${command},${program},${website},${now},${now})
      ON CONFLICT(id) DO UPDATE SET name=excluded.name,command=excluded.command,
        program=excluded.program,website=excluded.website,updated=excluded.updated`;
  const remove = (id: string) =>
    sql.withTransaction(
      Effect.gen(function* () {
        yield* sql`DELETE FROM maintenance_commands WHERE id=${id}`;
        yield* sql`DELETE FROM maintenance_installations WHERE id=${id}`;
        if (isAddedTool(id))
          yield* sql`UPDATE maintenance_incidents SET state='dismissed'
            WHERE installation=${id} AND state NOT IN ('dismissed','cancelled','resolved')`;
      }),
    );
  return { list, load, save, remove };
}
