import { describe, expect, it } from "vitest";
import { SqlError, UnknownError } from "effect/sql/SqlError";

import { toErrorWithSqlCause } from "./Errors.ts";

describe("toErrorWithSqlCause", () => {
  it("keeps the native SQLite message that the SqlError summary leaves out", () => {
    const native = Object.assign(new Error("CHECK constraint failed: state_known"), {
      errcode: 275,
    });
    const sqlError = new SqlError({
      reason: new UnknownError({ cause: native, message: "Failed to execute statement" }),
    });

    const wrapped = toErrorWithSqlCause(sqlError);

    expect(wrapped.message).toContain("Failed to execute statement");
    expect(wrapped.message).toContain("CHECK constraint failed: state_known");
    expect(wrapped.cause).toBe(sqlError);
  });

  it("leaves plain errors with the message they had before", () => {
    const stale = new Error("cleanup lease is stale");

    const wrapped = toErrorWithSqlCause(stale);

    expect(wrapped.message).toBe(String(stale));
    expect(wrapped.cause).toBe(stale);
  });
});
