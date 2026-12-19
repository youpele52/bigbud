import { assert } from "@effect/vitest";
import type { SqlError } from "effect/sql/SqlError";

/** SQLite extended result code for a CHECK constraint violation. */
const SQLITE_CONSTRAINT_CHECK = 275;

/**
 * Asserts a statement was refused by a SQLite CHECK constraint, not by some other SQL failure.
 *
 * Asserts on the driver error kept as the reason's cause: `SqlError`'s own message is only the
 * statement phase ("Failed to execute statement"). node:sqlite reports the extended result code
 * as `errcode` (not `errno`), so Effect classifies these failures as `UnknownError`, not
 * `ConstraintError`. The reason tag therefore does not identify a CHECK violation.
 */
export function assertCheckConstraintViolation(error: SqlError): void {
  const cause = error.reason.cause as
    | { readonly errcode?: unknown; readonly message?: unknown }
    | undefined;
  assert.equal(cause?.errcode, SQLITE_CONSTRAINT_CHECK);
  assert.match(String(cause?.message), /^CHECK constraint failed/);
}
