import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./cuaDriver.manifest", async () => {
  const { CUA_DRIVER_POLICY_SHA256 } = await import("@bigbud/shared/cua-driver/policy");
  return {
    validateCuaDriverRuntime: vi.fn(),
    cuaDriverPolicyDigest: () => CUA_DRIVER_POLICY_SHA256,
  };
});
vi.mock("./cuaDriver.process", () => ({ runCommand: vi.fn() }));

import { inspectCuaDriverCompatibility } from "./cuaDriver.compatibility";
import { validateCuaDriverRuntime } from "./cuaDriver.manifest";
import { runCommand } from "./cuaDriver.process";

const flags = ["--embedded", "--socket", "--host-bundle-id", "--pid-file"];

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(validateCuaDriverRuntime).mockResolvedValue({
    schema_version: "1",
    binary_version: "0.39.0",
    binary_path: "/driver",
    mcp_invocation: { command: "/driver", args: ["mcp"] },
  });
  vi.mocked(runCommand).mockResolvedValue({ code: 0, stdout: flags.join("\n"), stderr: "" });
});

describe("runtime compatibility preflight", () => {
  it("accepts a newer driver with the embedded CLI contract and private PID support", async () => {
    await expect(
      inspectCuaDriverCompatibility("/driver", "/policy", "/state"),
    ).resolves.toMatchObject({
      version: "0.39.0",
      honoursPidFile: true,
      honoursCursorTheme: false,
      profile: { release: null, strictMcp: true, policy: { version: "1" } },
    });
    // The policy digest is checked before the binary runs, then not again.
    expect(validateCuaDriverRuntime).toHaveBeenCalledWith("/driver", undefined, "/state", 2_000);
    expect(runCommand).toHaveBeenCalledWith(
      "/driver",
      ["serve", "--help"],
      expect.objectContaining({
        CUA_DRIVER_RS_HOME: "/state",
      }),
      2_000,
    );
  });

  it.each(flags)("rejects a newer driver missing %s", async (missing) => {
    vi.mocked(runCommand).mockResolvedValue({
      code: 0,
      stdout: flags.filter((flag) => flag !== missing).join("\n"),
      stderr: "",
    });
    await expect(inspectCuaDriverCompatibility("/driver", "/policy", "/state")).rejects.toThrow(
      missing,
    );
  });

  it("propagates manifest failures before any CLI probe", async () => {
    vi.mocked(validateCuaDriverRuntime).mockRejectedValue(new Error("unsupported manifest"));
    await expect(inspectCuaDriverCompatibility("/driver", "/policy", "/state")).rejects.toThrow(
      "unsupported manifest",
    );
    expect(runCommand).not.toHaveBeenCalled();
  });

  it("does not treat a failed help command as evidence of support", async () => {
    vi.mocked(runCommand).mockResolvedValue({
      code: 1,
      stdout: flags.join(" "),
      stderr: "unsupported serve",
    });
    await expect(inspectCuaDriverCompatibility("/driver", "/policy", "/state")).rejects.toThrow(
      "unsupported serve",
    );
  });

  it.each([
    ["0.38.0", true, true],
    ["0.9.1", false, false],
  ] as const)(
    "uses the reviewed capability tables for %s without a CLI probe",
    async (version, pid, theme) => {
      vi.mocked(validateCuaDriverRuntime).mockResolvedValue({
        schema_version: "1",
        binary_version: version,
        binary_path: "/driver",
        mcp_invocation: { command: "/driver", args: ["mcp"] },
      });
      await expect(
        inspectCuaDriverCompatibility("/driver", "/policy", "/state", version),
      ).resolves.toMatchObject({
        version,
        honoursPidFile: pid,
        honoursCursorTheme: theme,
        profile: { release: { version }, strictMcp: false },
      });
      expect(runCommand).not.toHaveBeenCalled();
    },
  );

  it("keeps a binary reporting the 0.76.3 candidate on the strict probed path", async () => {
    vi.mocked(validateCuaDriverRuntime).mockResolvedValue({
      schema_version: "1",
      binary_version: "0.76.3",
      binary_path: "/driver",
      mcp_invocation: { command: "/driver", args: ["mcp"] },
    });
    await expect(
      inspectCuaDriverCompatibility("/driver", "/policy", "/state"),
    ).resolves.toMatchObject({
      version: "0.76.3",
      honoursPidFile: true,
      honoursCursorTheme: false,
      // No install metadata: the reported version never selects the candidate profile.
      profile: { release: null, policy: { version: "1" } },
    });
    expect(runCommand).toHaveBeenCalledWith(
      "/driver",
      ["serve", "--help"],
      expect.anything(),
      2_000,
    );

    vi.mocked(runCommand).mockResolvedValue({
      code: 0,
      stdout: [...flags, "--cursor-theme"].join("\n"),
      stderr: "",
    });
    await expect(
      inspectCuaDriverCompatibility("/driver", "/policy", "/state"),
    ).resolves.toMatchObject({
      // Advertising the flag is not evidence: the theme stays off until reviewed.
      honoursCursorTheme: false,
    });

    vi.mocked(runCommand).mockResolvedValue({
      code: 0,
      stdout: ["--embedded", "--socket", "--host-bundle-id", "--cursor-theme"].join("\n"),
      stderr: "",
    });
    await expect(inspectCuaDriverCompatibility("/driver", "/policy", "/state")).rejects.toThrow(
      "--pid-file",
    );
  });

  it("selects the candidate profile only from install metadata, and still probes its CLI", async () => {
    const manifest = await import("./cuaDriver.manifest");
    const { cuaDriverReleaseProfile } = await import("@bigbud/shared/cua-driver/policyProfile");
    vi.spyOn(manifest, "cuaDriverPolicyDigest").mockReturnValue(
      cuaDriverReleaseProfile("0.76.3").policy.sha256,
    );
    vi.mocked(validateCuaDriverRuntime).mockResolvedValue({
      schema_version: "1",
      binary_version: "0.76.3",
      binary_path: "/driver",
      mcp_invocation: { command: "/driver", args: ["mcp"] },
    });
    await expect(
      inspectCuaDriverCompatibility("/driver", "/policy", "/state", "0.76.3"),
    ).resolves.toMatchObject({
      honoursCursorTheme: false,
      profile: { release: { version: "0.76.3" }, strictMcp: true, policy: { version: "2" } },
    });
    expect(runCommand).toHaveBeenCalledWith(
      "/driver",
      ["serve", "--help"],
      expect.anything(),
      2_000,
    );
  });

  it("rejects a candidate install with the legacy policy before running the binary", async () => {
    await expect(
      inspectCuaDriverCompatibility("/driver", "/policy", "/state", "0.76.3"),
    ).rejects.toThrow("policy allowed for 0.76.3");
    expect(validateCuaDriverRuntime).not.toHaveBeenCalled();
  });
});
