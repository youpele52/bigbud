import * as Schema from "effect/Schema";
import { expect, it } from "vitest";
import { MaintenanceInput, MaintenancePolicy } from "./maintenance";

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

it("prepares repairs for the user unless automatic sending was chosen", () => {
  const saved = {
    checks: true,
    intervalDays: 3,
    startMinute: 120,
    endMinute: 300,
    allowBattery: false,
    allowMetered: false,
  };
  const decode = Schema.decodeUnknownSync(MaintenancePolicy);
  expect(decode(saved).failureAction).toBe("draft");
  expect(decode({ ...saved, failureAction: "auto" }).failureAction).toBe("auto");
  expect(() => decode({ ...saved, failureAction: "always" })).toThrow();
});

it("approves one exact change list, and no longer accepts the old repair actions", () => {
  expect(accepts({ action: "approve", operationId: "one", digest: "list" })).toBe(true);
  expect(accepts({ action: "approve", operationId: "one" })).toBe(false);
  expect(accepts({ action: "cancelOperation", operationId: "one" })).toBe(true);
  expect(accepts({ action: "dismiss", incidentId: "one" })).toBe(true);
  expect(accepts({ action: "resolve", incidentId: "one" })).toBe(false);
});

it("accepts one plain command line and only an https site for a user's own tool", () => {
  const tool = {
    action: "saveCommand",
    revision: 1,
    installationId: null,
    name: "ripgrep",
    command: "brew upgrade ripgrep && rg --version",
    program: "rg",
    website: "https://example.com",
    automatic: true,
  };
  expect(accepts(tool)).toBe(true);
  expect(accepts({ ...tool, installationId: "codex", program: null, website: null })).toBe(true);
  for (const command of ["", "   ", "true\nrm x", "a\u0000b", "x".repeat(2001)])
    expect(accepts({ ...tool, command })).toBe(false);
  for (const website of ["http://example.com", "file:///etc", "https://me:pw@example.com", "x"])
    expect(accepts({ ...tool, website })).toBe(false);
  expect(accepts({ action: "removeCommand", installationId: "custom:one" })).toBe(true);
});
