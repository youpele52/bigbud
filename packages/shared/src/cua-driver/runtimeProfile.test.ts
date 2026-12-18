import { describe, expect, it } from "vitest";

import { cuaDriverReleaseProfile } from "./policyProfile.ts";
import {
  CUA_DRIVER_RELEASE_PROFILE_KEY,
  assertCuaDriverLaunchEnvironment,
  assertCuaDriverPolicyDigest,
  cuaDriverRuntimeProfileEnvironment,
  cuaDriverRuntimeProfileFromEnvironment,
  selectCuaDriverRuntimeProfile,
} from "./runtimeProfile.ts";

const V1 = cuaDriverReleaseProfile("0.38.0").policy.sha256;
const V2 = cuaDriverReleaseProfile("0.76.3").policy.sha256;

describe("selectCuaDriverRuntimeProfile", () => {
  it.each([
    ["0.9.1", V1, "1", false],
    ["0.38.0", V1, "1", false],
    ["0.76.3", V2, "2", true],
  ] as const)("selects %s from matching install metadata", (version, sha, policy, strict) => {
    const profile = selectCuaDriverRuntimeProfile({
      expectedVersion: version,
      reportedVersion: version,
      policySha256: sha,
    });
    expect(profile.release?.version).toBe(version);
    expect(profile.policy.version).toBe(policy);
    expect(profile.strictMcp).toBe(strict);
    // Only 0.76.3 has native evidence that it advertises exactly its allowlist.
    expect(profile.exclusiveMcp).toBe(version === "0.76.3");
  });

  it("rejects a reported version that differs from the install metadata", () => {
    expect(() =>
      selectCuaDriverRuntimeProfile({
        expectedVersion: "0.76.3",
        reportedVersion: "0.38.0",
        policySha256: V2,
      }),
    ).toThrow("reports version 0.38.0, expected 0.76.3");
  });

  it.each([
    ["0.76.3", V1],
    ["0.38.0", V2],
    ["0.76.3", null],
    ["0.38.0", "0".repeat(64)],
  ])("rejects %s with a policy it does not allow", (version, sha) => {
    expect(() =>
      selectCuaDriverRuntimeProfile({
        expectedVersion: version,
        reportedVersion: version,
        policySha256: sha,
      }),
    ).toThrow(`policy allowed for ${version}`);
  });

  it.each(["0.76.4", "toString", ""])("rejects unsupported expected version %j", (version) => {
    expect(() =>
      selectCuaDriverRuntimeProfile({
        expectedVersion: version,
        reportedVersion: version,
        policySha256: V1,
      }),
    ).toThrow("is not a supported release");
  });

  it("keeps an unverified runtime on policy v1, even when it reports the candidate", () => {
    const profile = selectCuaDriverRuntimeProfile({
      expectedVersion: null,
      reportedVersion: "0.76.3",
      policySha256: V1,
    });
    expect(profile.release).toBeNull();
    expect(profile.policy.version).toBe("1");
    expect(profile.policy.requiredTools).toContain("get_session_state");
    expect(profile.strictMcp).toBe(true);
    expect(cuaDriverRuntimeProfileEnvironment(profile)).toEqual({});
  });

  it("keeps reviewed unverified releases off forced validation, as before", () => {
    const profile = selectCuaDriverRuntimeProfile({
      expectedVersion: null,
      reportedVersion: "0.38.0",
      policySha256: null,
    });
    expect(profile.strictMcp).toBe(false);
  });

  it("never lets an unverified runtime load the candidate policy", () => {
    expect(() =>
      selectCuaDriverRuntimeProfile({
        expectedVersion: null,
        reportedVersion: "0.76.3",
        policySha256: V2,
      }),
    ).toThrow("pinned policy digest");
  });
});

describe("assertCuaDriverPolicyDigest", () => {
  it("checks the policy before any execution", () => {
    expect(() => assertCuaDriverPolicyDigest("0.76.3", V2)).not.toThrow();
    expect(() => assertCuaDriverPolicyDigest(null, V1)).not.toThrow();
    expect(() => assertCuaDriverPolicyDigest("0.76.3", V1)).toThrow();
  });
});

describe("runtime profile environment", () => {
  it("round-trips only the verified release version", () => {
    const selected = selectCuaDriverRuntimeProfile({
      expectedVersion: "0.76.3",
      reportedVersion: "0.76.3",
      policySha256: V2,
    });
    const env = cuaDriverRuntimeProfileEnvironment(selected);
    expect(env).toEqual({ [CUA_DRIVER_RELEASE_PROFILE_KEY]: "0.76.3" });
    expect(cuaDriverRuntimeProfileFromEnvironment(env)).toEqual(selected);
  });

  it("defaults to the legacy policy for standalone servers", () => {
    const profile = cuaDriverRuntimeProfileFromEnvironment({});
    expect(profile.release).toBeNull();
    expect(profile.policy.version).toBe("1");
    expect(profile.strictMcp).toBe(false);
  });

  it("honours the forced validation flag on any profile", () => {
    expect(cuaDriverRuntimeProfileFromEnvironment({ BIGBUD_CUA_VALIDATE_MCP: "1" }).strictMcp).toBe(
      true,
    );
    expect(
      cuaDriverRuntimeProfileFromEnvironment({
        [CUA_DRIVER_RELEASE_PROFILE_KEY]: "0.38.0",
        BIGBUD_CUA_VALIDATE_MCP: "1",
      }).strictMcp,
    ).toBe(true);
  });

  it.each(["0.76.4", "constructor", "2"])("fails closed on unknown profile %j", (value) => {
    expect(() =>
      cuaDriverRuntimeProfileFromEnvironment({ [CUA_DRIVER_RELEASE_PROFILE_KEY]: value }),
    ).toThrow("is not supported");
  });
});

describe("desktop-managed launch environment", () => {
  const managed = { BIGBUD_CUA_DESKTOP_MANAGED: "1" };

  it("leaves a standalone server's environment alone", () => {
    expect(() => assertCuaDriverLaunchEnvironment({})).not.toThrow();
  });

  it("requires both the verified driver and its private endpoint", () => {
    expect(() => assertCuaDriverLaunchEnvironment(managed)).toThrow(
      "desktop runtime is not running",
    );
    expect(() =>
      assertCuaDriverLaunchEnvironment({ ...managed, BIGBUD_CUA_DRIVER_PATH: "/cua" }),
    ).toThrow("desktop runtime is not running");
    expect(() =>
      assertCuaDriverLaunchEnvironment({ ...managed, BIGBUD_CUA_ENDPOINT: "/run/cua.sock" }),
    ).toThrow("desktop runtime is not running");
    expect(() =>
      assertCuaDriverLaunchEnvironment({
        ...managed,
        BIGBUD_CUA_DRIVER_PATH: "/cua",
        BIGBUD_CUA_ENDPOINT: " /run/cua.sock ",
      }),
    ).not.toThrow();
  });
});
