import { createHash } from "node:crypto";

import { CUA_DRIVER_POLICY_YAML } from "@bigbud/shared/cua-driver/policy";
import { cuaDriverReleaseProfile } from "@bigbud/shared/cua-driver/policyProfile";
import { selectCuaDriverRelease } from "@bigbud/shared/cua-driver/release";
import { describe, expect, it } from "vitest";

import { packagedCuaDriverPolicyYaml, resolvePackagedCuaDriverRelease } from "./cuaDriver.ts";

describe("resolvePackagedCuaDriverRelease", () => {
  it("stages the static 0.38.0 pin for every desktop build target", () => {
    const targets = [
      ["mac", "arm64", "darwin", "arm64"],
      ["mac", "x64", "darwin", "x64"],
      ["mac", "universal", "darwin", "arm64"],
      ["win", "x64", "win32", "x64"],
      ["win", "arm64", "win32", "arm64"],
      ["linux", "x64", "linux", "x64"],
      ["linux", "arm64", "linux", "arm64"],
    ] as const;
    for (const [platform, arch, runtimePlatform, runtimeArch] of targets) {
      const release = resolvePackagedCuaDriverRelease(platform, arch);
      expect(release).toEqual(selectCuaDriverRelease("0.38.0", runtimePlatform, runtimeArch));
      expect(release.tag).toBe("cua-driver-rs-v0.38.0");
      expect(release.artifact.archiveName.startsWith("cua-driver-rs-0.38.0-")).toBe(true);
      expect(release.artifact.appPath).toBeNull();
    }
  });
});

describe("packagedCuaDriverPolicyYaml", () => {
  it("stages the policy whose digest the staged release's profile requires", () => {
    for (const version of ["0.38.0", "0.76.3"] as const) {
      const release = selectCuaDriverRelease(version, "darwin", "arm64");
      const yaml = packagedCuaDriverPolicyYaml(release);
      const digest = createHash("sha256").update(yaml).digest("hex");
      expect(digest).toBe(cuaDriverReleaseProfile(version).policy.sha256);
    }
  });

  it("keeps the v1 policy for the current pin", () => {
    expect(packagedCuaDriverPolicyYaml(resolvePackagedCuaDriverRelease("mac", "arm64"))).toBe(
      CUA_DRIVER_POLICY_YAML,
    );
  });
});
