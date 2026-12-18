import { selectCuaDriverRelease } from "@bigbud/shared/cua-driver/release";
import { describe, expect, it } from "vitest";

import { resolvePackagedCuaDriverRelease } from "./cuaDriver.ts";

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
