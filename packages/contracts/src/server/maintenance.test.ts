import * as Schema from "effect/Schema";
import { expect, it } from "vitest";
import { MaintenanceInput } from "./maintenance";

const accepts = Schema.is(MaintenanceInput);

it("distinguishes individual checks from global checks and install commands", () => {
  expect(accepts({ action: "check" })).toBe(true);
  expect(accepts({ action: "checkProgram", installationId: "codex" })).toBe(true);
  expect(accepts({ action: "checkProgram" })).toBe(false);
  expect(accepts({ action: "checkProgram", installationId: "" })).toBe(false);
});

it("requires a revision and a boolean for each independent preference", () => {
  for (const action of ["toggleChecks", "toggle"]) {
    const input = { action, installationId: "desktop", enabled: false };
    expect(accepts(input)).toBe(false);
    expect(accepts({ ...input, revision: 1 })).toBe(true);
    expect(accepts({ ...input, revision: 1, enabled: "false" })).toBe(false);
  }
});
