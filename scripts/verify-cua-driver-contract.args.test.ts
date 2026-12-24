import { describe, expect, it } from "vitest";

import {
  cuaDriverContractHostTarget,
  parseCuaDriverContractArgs,
} from "./verify-cua-driver-contract.args.ts";

describe("verify-cua-driver-contract arguments", () => {
  it("defaults to compare-only for an explicit known version", () => {
    expect(parseCuaDriverContractArgs(["--version", "0.38.0"])).toEqual({
      version: "0.38.0",
      record: false,
    });
    expect(parseCuaDriverContractArgs(["--record", "--version", "0.9.1"])).toEqual({
      version: "0.9.1",
      record: true,
    });
  });

  it("parses the 0.76.3 candidate", () => {
    expect(parseCuaDriverContractArgs(["--version", "0.76.3"]).version).toBe("0.76.3");
  });

  it.each([
    [[], /--version is required/],
    [["--record"], /--version is required/],
    [["--version"], /--version requires a value/],
    [["--version", "--record"], /--version requires a value/],
    [["--version", "0.40.0"], /Unknown Cua Driver version '0\.40\.0'/],
    [["--version", "latest"], /Unknown Cua Driver version/],
    [["--version", "toString"], /Unknown Cua Driver version/],
    [["--version", "0.38.0", "--version", "0.9.1"], /given twice/],
    [["--version", "0.38.0", "--record", "--record"], /given twice/],
    [["--version", "0.38.0", "--write"], /Unknown argument '--write'/],
  ])("rejects %j", (argv, message) => {
    expect(() => parseCuaDriverContractArgs(argv)).toThrow(message);
  });

  it("accepts only supported host targets", () => {
    expect(cuaDriverContractHostTarget("darwin", "arm64")).toEqual({
      platform: "darwin",
      arch: "arm64",
    });
    expect(() => cuaDriverContractHostTarget("freebsd", "x64")).toThrow(/platform 'freebsd'/);
    expect(() => cuaDriverContractHostTarget("linux", "ia32")).toThrow(/architecture 'ia32'/);
  });
});
