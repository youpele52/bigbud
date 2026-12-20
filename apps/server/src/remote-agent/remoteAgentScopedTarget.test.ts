import { expect, it, vi } from "vitest";
import { build } from "./remoteAgentAdmission.fixtures.ts";
import { RemoteAgentConnection } from "./remoteAgentConnection.ts";
import {
  validateRemoteAgentRuntime,
  validateScopedWorkspaceRuntime,
} from "./remoteAgentRuntime.ts";
import { matchesScopedWorkspacePlatform, scopedDarwinTarget } from "./remoteAgentScopedTarget.ts";

const linux = build(1, true).runtime;
const darwin = { ...linux, targetTriple: scopedDarwinTarget };

it("binds the scoped hello to both the exact target OS and architecture", () => {
  const mac = { os: "macos", architecture: "aarch64" };
  expect(matchesScopedWorkspacePlatform(scopedDarwinTarget, mac)).toBe(true);
  expect(matchesScopedWorkspacePlatform(scopedDarwinTarget, { ...mac, os: "linux" })).toBe(false);
  expect(
    matchesScopedWorkspacePlatform(scopedDarwinTarget, { ...mac, architecture: "x86_64" }),
  ).toBe(false);
  expect(
    matchesScopedWorkspacePlatform("x86_64-apple-darwin", { os: "macos", architecture: "x86_64" }),
  ).toBe(false);
  expect(matchesScopedWorkspacePlatform(linux.targetTriple, mac)).toBe(false);
  expect(
    matchesScopedWorkspacePlatform(linux.targetTriple, { os: "linux", architecture: "aarch64" }),
  ).toBe(true);
});

it("does not enable the normal SSH owner, installers, legacy binaries or inconsistent runtime paths", async () => {
  expect(validateScopedWorkspaceRuntime(darwin)).toEqual(darwin);
  expect(() => validateScopedWorkspaceRuntime({ ...darwin, origin: "legacy-external" })).toThrow();
  expect(() =>
    validateScopedWorkspaceRuntime({ ...darwin, binaryPath: "/another/binary" }),
  ).toThrow();
  expect(() => validateRemoteAgentRuntime(darwin)).toThrow();
  expect(validateRemoteAgentRuntime(linux)).toEqual(linux);
  const openAgentProxy = vi.fn(async (): Promise<never> => {
    throw new Error("must not dial");
  });
  await expect(
    RemoteAgentConnection.ssh({
      executionTargetId: "ssh:unavailable",
      runtime: darwin,
      owner: { openAgentProxy },
    }),
  ).rejects.toThrow("Unsupported runtime target");
  expect(openAgentProxy).not.toHaveBeenCalled();
});
