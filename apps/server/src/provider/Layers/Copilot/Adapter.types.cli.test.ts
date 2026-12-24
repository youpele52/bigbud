import { describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import Path from "node:path";

import {
  COPILOT_RUNTIME_MISSING_MESSAGE,
  copilotNativePackageName,
  makeCopilotClientSetup,
  resolveCopilotRuntimeInvocation as resolveInvocation,
} from "./Adapter.types.cli.ts";
import { loadCopilotSdk } from "./copilotSdk.lazy.ts";

const absent = Path.join(tmpdir(), `copilot-cli-absent-${randomUUID()}`);
function resolveCopilotRuntimeInvocation(
  binary: string,
  input: Parameters<typeof resolveInvocation>[1] = {},
) {
  return resolveInvocation(binary, { managedRoot: absent, env: { PATH: "" }, ...input });
}

describe("CopilotAdapter.types.cli", () => {
  it.each([
    [{ platform: "darwin", arch: "arm64", isMusl: false }, "@github/copilot-darwin-arm64"],
    [{ platform: "darwin", arch: "x64", isMusl: false }, "@github/copilot-darwin-x64"],
    [{ platform: "win32", arch: "arm64", isMusl: false }, "@github/copilot-win32-arm64"],
    [{ platform: "win32", arch: "x64", isMusl: false }, "@github/copilot-win32-x64"],
    [{ platform: "linux", arch: "arm64", isMusl: false }, "@github/copilot-linux-arm64"],
    [{ platform: "linux", arch: "x64", isMusl: false }, "@github/copilot-linux-x64"],
    [{ platform: "linux", arch: "arm64", isMusl: true }, "@github/copilot-linuxmusl-arm64"],
    [{ platform: "linux", arch: "x64", isMusl: true }, "@github/copilot-linuxmusl-x64"],
  ] as const)("selects %s", (input, expected) => {
    expect(copilotNativePackageName(input)).toBe(expected);
  });

  it("prefers a configured executable", () => {
    expect(resolveCopilotRuntimeInvocation(Path.join(absent, "copilot"))).toEqual({
      path: Path.join(absent, "copilot"),
      args: [],
      source: "configured",
    });
  });

  it("uses the platform-native runtime in Electron", () => {
    expect(
      resolveCopilotRuntimeInvocation("copilot", {
        isElectron: true,
        platform: "darwin",
        arch: "arm64",
        isMusl: false,
        resolve: (id) => `/runtime/${id}/copilot`,
      }),
    ).toEqual({
      path: "/runtime/@github/copilot-darwin-arm64/copilot",
      args: [],
      source: "bundled-native",
    });
  });

  it("does not fall back to the SDK JavaScript launcher when the native runtime is missing", () => {
    expect(() =>
      resolveCopilotRuntimeInvocation("copilot", {
        isElectron: true,
        platform: "darwin",
        arch: "arm64",
        isMusl: false,
        resolve: () => {
          throw new Error("missing package");
        },
        env: { PATH: "" },
        resolveSdk: () => undefined,
      }),
    ).toThrow("Unable to resolve the bundled Copilot runtime package @github/copilot-darwin-arm64");
  });

  it("reports unsupported Electron platforms explicitly", () => {
    expect(() =>
      resolveCopilotRuntimeInvocation("copilot", {
        isElectron: true,
        platform: "freebsd",
        arch: "x64",
        isMusl: false,
      }),
    ).toThrow("No bundled Copilot runtime is available for freebsd/x64");
  });

  it("spawns the SDK's own runtime explicitly outside Electron when PATH has no copilot", () => {
    expect(
      resolveCopilotRuntimeInvocation("copilot", {
        isElectron: false,
        platform: "linux",
        arch: "x64",
        isMusl: false,
        resolveSdk: (target) => `/sdk/${target}/copilot-runtime`,
      }),
    ).toEqual({ path: "/sdk/linux-x64/copilot-runtime", args: [], source: "sdk" });
  });

  it("prefers copilot on PATH over the SDK runtime outside Electron", async () => {
    const bin = await mkdtemp(Path.join(tmpdir(), "copilot-path-"));
    try {
      const copilot = Path.join(bin, "copilot");
      await writeFile(copilot, "#!/bin/sh\n", { mode: 0o755 });
      expect(
        resolveCopilotRuntimeInvocation("copilot", {
          isElectron: false,
          env: { PATH: bin },
          resolveSdk: () => "/sdk/copilot-runtime",
        }),
      ).toEqual({ path: copilot, args: [], source: "existing" });
    } finally {
      await rm(bin, { recursive: true, force: true });
    }
  });

  it("finds nothing outside Electron when neither PATH nor the SDK has a runtime", () => {
    expect(
      resolveCopilotRuntimeInvocation("copilot", {
        isElectron: false,
        resolveSdk: () => undefined,
      }),
    ).toBeUndefined();
  });
  it("retains a working legacy SDK-native stdio wrapper when the standalone package is absent", () => {
    expect(
      resolveCopilotRuntimeInvocation("copilot", {
        isElectron: true,
        platform: "darwin",
        arch: "arm64",
        isMusl: false,
        resolve: () => {
          throw new Error("no standalone");
        },
        resolveSdk: () => "/legacy/copilot-runtime",
      }),
    ).toEqual({ path: "/legacy/copilot-runtime", args: [], source: "sdk" });
  });
  it("uses explicit standalone stdio in packaged Node backends as well as Electron", () => {
    expect(
      resolveCopilotRuntimeInvocation("copilot", {
        env: { PATH: "", BIGBUD_DESKTOP_PACKAGED: "1" },
        platform: "darwin",
        arch: "arm64",
        isMusl: false,
        resolve: () => "/bundled/copilot",
      })?.source,
    ).toBe("bundled-native");
  });
});

describe("SDK v2 client options", () => {
  const resolution = { managedRoot: absent, env: { PATH: "" }, isElectron: false };

  it("always spawns the resolved runtime over stdio with an explicit mode", async () => {
    await loadCopilotSdk();
    const bin = await mkdtemp(Path.join(tmpdir(), "copilot-setup-"));
    try {
      const copilot = Path.join(bin, "copilot");
      await writeFile(copilot, "#!/bin/sh\n", { mode: 0o755 });
      const { options, invocation } = makeCopilotClientSetup(
        { binaryPath: copilot, workingDirectory: "/work" },
        resolution,
      );
      expect(invocation).toEqual({ path: copilot, args: [], source: "configured" });
      expect(options.mode).toBe("coding-agent");
      expect(options.runtime).toMatchObject({
        kind: "spawned-stdio",
        path: copilot,
        workingDirectory: "/work",
      });
      expect(options.observability).toEqual({ logLevel: "error" });
      for (const key of ["connection", "workingDirectory", "logLevel"]) {
        expect(options).not.toHaveProperty(key);
      }
      expect(
        makeCopilotClientSetup({ binaryPath: copilot, mode: "empty" }, resolution).options.mode,
      ).toBe("empty");
    } finally {
      await rm(bin, { recursive: true, force: true });
    }
  });

  it("fails with the missing-runtime error instead of letting the SDK pick a runtime", async () => {
    await loadCopilotSdk();
    expect(() =>
      makeCopilotClientSetup(
        { binaryPath: "copilot" },
        { ...resolution, resolveSdk: () => undefined },
      ),
    ).toThrow(COPILOT_RUNTIME_MISSING_MESSAGE);
  });
});
