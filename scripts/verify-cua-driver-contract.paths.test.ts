import { describe, expect, it } from "vitest";

import { CUA_DRIVER_VERSION } from "@bigbud/shared/cua-driver/release";

import {
  cuaDriverContractFixtureDir,
  cuaDriverContractReadme,
  cuaDriverContractRecordDir,
} from "./verify-cua-driver-contract.paths.ts";

describe("verify-cua-driver-contract fixture paths", () => {
  it("derives the fixture folder from the pinned version instead of a fixed 0.9.1 folder", () => {
    expect(cuaDriverContractFixtureDir("/repo", CUA_DRIVER_VERSION)).toBe(
      `/repo/scripts/fixtures/cua-driver/${CUA_DRIVER_VERSION}`,
    );
    expect(cuaDriverContractFixtureDir("/repo", "0.38.0")).toBe(
      "/repo/scripts/fixtures/cua-driver/0.38.0",
    );
  });

  it("compares and records only under <version>/<platform>-<arch>", () => {
    expect(cuaDriverContractRecordDir("/repo", "0.38.0", "darwin", "arm64")).toBe(
      "/repo/scripts/fixtures/cua-driver/0.38.0/darwin-arm64",
    );
    expect(cuaDriverContractRecordDir("/repo", "0.9.1", "linux", "x64")).toBe(
      "/repo/scripts/fixtures/cua-driver/0.9.1/linux-x64",
    );
  });

  it.each([
    ["../0.38.0", "darwin", "arm64"],
    ["0.38.0", "..", "arm64"],
    ["0.38.0", "darwin", "arm64/.."],
    ["", "darwin", "arm64"],
  ])("rejects path segments that could escape the folder: %s %s %s", (version, platform, arch) => {
    expect(() => cuaDriverContractRecordDir("/repo", version, platform, arch)).toThrow(
      /Invalid fixture path segment/,
    );
  });

  it("names the captured version, target and record command in the README", () => {
    expect(cuaDriverContractReadme("0.38.0", "darwin", "arm64")).toMatch(
      /^# cua-driver 0\.38\.0 contract \(darwin-arm64\)\n\nCaptured by `bun run scripts\/verify-cua-driver-contract\.ts --version 0\.38\.0 --record` on darwin\/arm64\./,
    );
  });
});
