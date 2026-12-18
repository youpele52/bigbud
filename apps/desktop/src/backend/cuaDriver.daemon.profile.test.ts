import { describe, expect, it } from "vitest";

import { compatibilityFor } from "./cuaDriver.compatibility.testSupport";
import { cuaDriverDaemonProfileEnvironment } from "./cuaDriver.daemon.profile";

describe("cuaDriverDaemonProfileEnvironment", () => {
  it("hands a verified candidate's release to the backend and forces validation", () => {
    expect(
      cuaDriverDaemonProfileEnvironment(compatibilityFor("0.76.3", { verified: true })),
    ).toEqual({ BIGBUD_CUA_VALIDATE_MCP: "1", BIGBUD_CUA_RELEASE_PROFILE: "0.76.3" });
  });

  it("names a verified legacy release without forcing validation", () => {
    expect(
      cuaDriverDaemonProfileEnvironment(compatibilityFor("0.38.0", { verified: true })),
    ).toEqual({ BIGBUD_CUA_RELEASE_PROFILE: "0.38.0" });
  });

  it.each(["0.76.3", "0.39.0", null])(
    "keeps unverified runtime %j on the strict legacy path with no profile",
    (version) => {
      expect(cuaDriverDaemonProfileEnvironment(compatibilityFor(version))).toEqual({
        BIGBUD_CUA_VALIDATE_MCP: "1",
      });
    },
  );

  it("never sends policy bytes, paths or commands", () => {
    const env = cuaDriverDaemonProfileEnvironment(compatibilityFor("0.76.3", { verified: true }));
    expect(Object.keys(env).toSorted()).toEqual([
      "BIGBUD_CUA_RELEASE_PROFILE",
      "BIGBUD_CUA_VALIDATE_MCP",
    ]);
  });
});
