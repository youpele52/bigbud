import { describe, expect, it } from "vitest";

import { guardCuaDriverInstall, parseCuaDriverInstallRequest } from "./cuaDriver.installGuard";

const guard = (
  permittedOperation: "none" | "install" | "repair" | "update",
  request?: { intent: "install" | "repair" | "update"; expectedSelectionRevision: string },
) => guardCuaDriverInstall({ request, permittedOperation, selectionRevision: "rev-1" });

describe("Cua Driver install guard", () => {
  it("lets a legacy call install or repair but never update", () => {
    expect(guard("install")).toEqual({ allowed: true, operation: "install" });
    expect(guard("repair")).toEqual({ allowed: true, operation: "repair" });
    expect(guard("update")).toMatchObject({ allowed: false, outcome: "unchanged" });
    expect(guard("none")).toMatchObject({ allowed: false });
  });

  it("requires the permitted intent and the current selection revision", () => {
    expect(guard("update", { intent: "update", expectedSelectionRevision: "rev-1" })).toEqual({
      allowed: true,
      operation: "update",
    });
    expect(guard("update", { intent: "update", expectedSelectionRevision: "rev-0" })).toMatchObject(
      { allowed: false, message: expect.stringContaining("changed") },
    );
    expect(guard("repair", { intent: "update", expectedSelectionRevision: "rev-1" }).allowed).toBe(
      false,
    );
    expect(guard("none", { intent: "repair", expectedSelectionRevision: "rev-1" }).allowed).toBe(
      false,
    );
  });

  it("parses only the two known fields", () => {
    expect(parseCuaDriverInstallRequest(undefined)).toBeUndefined();
    expect(
      parseCuaDriverInstallRequest({ intent: "repair", expectedSelectionRevision: "r", url: "x" }),
    ).toEqual({ intent: "repair", expectedSelectionRevision: "r" });
    for (const invalid of [
      "repair",
      [],
      { intent: "downgrade", expectedSelectionRevision: "r" },
      { intent: "repair", expectedSelectionRevision: "" },
      { intent: "repair", expectedSelectionRevision: "r".repeat(129) },
    ]) {
      expect(parseCuaDriverInstallRequest(invalid)).toBe("invalid");
    }
  });
});
