import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { buildBackendChildEnvironment } from "./backendEnv";
import { resolvePackagedProviderSandboxPlan } from "../env/pathResolver.platform";

vi.mock("../logging/logging", () => ({ backendChildEnv: () => ({ ...process.env }) }));

const linuxLauncher = "/opt/bigbud/resources/server/provider-sandbox/bin/bigbud-linux-sandbox";
const windowsLauncher =
  "C:/bigbud/resources/server/provider-sandbox/bin/bigbud-windows-sandbox.exe";

beforeEach(() => {
  vi.stubEnv("BIGBUD_LINUX_SANDBOX_BINARY", "/tmp/untrusted-linux-sandbox");
  vi.stubEnv("BIGBUD_WINDOWS_SANDBOX_BINARY", "C:/untrusted/bigbud-windows-sandbox.exe");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

function backendEnv(input: {
  readonly isPackaged: boolean;
  readonly platform: NodeJS.Platform;
  readonly launcher?: string | null;
}) {
  return buildBackendChildEnvironment({
    packagedBundledSkillsDir: null,
    packagedBundledAgentsDir: null,
    packagedWorkspaceAgentBinary: null,
    packagedDesktopSupervisorBinary: null,
    packagedProviderSandboxBinary: input.launcher ?? null,
    platform: input.platform,
    computerUseRuntimeEnv: {},
    backendNodeExecutable: process.execPath,
    isPackaged: input.isPackaged,
    backendMaxOldSpaceMb: null,
  });
}

it("exports only the staged launcher under the platform's variable when packaged", () => {
  const linux = backendEnv({ isPackaged: true, platform: "linux", launcher: linuxLauncher });
  expect(linux.BIGBUD_LINUX_SANDBOX_BINARY).toBe(linuxLauncher);
  expect(linux).not.toHaveProperty("BIGBUD_WINDOWS_SANDBOX_BINARY");

  const windows = backendEnv({ isPackaged: true, platform: "win32", launcher: windowsLauncher });
  expect(windows.BIGBUD_WINDOWS_SANDBOX_BINARY).toBe(windowsLauncher);
  expect(windows).not.toHaveProperty("BIGBUD_LINUX_SANDBOX_BINARY");
});

it("clears inherited launcher paths when a packaged build staged none (or on macOS)", () => {
  for (const platform of ["linux", "win32", "darwin"] as const) {
    const environment = backendEnv({ isPackaged: true, platform });
    expect(environment).not.toHaveProperty("BIGBUD_LINUX_SANDBOX_BINARY");
    expect(environment).not.toHaveProperty("BIGBUD_WINDOWS_SANDBOX_BINARY");
  }
  const mac = backendEnv({ isPackaged: true, platform: "darwin", launcher: linuxLauncher });
  expect(mac).not.toHaveProperty("BIGBUD_LINUX_SANDBOX_BINARY");
  expect(mac).not.toHaveProperty("BIGBUD_WINDOWS_SANDBOX_BINARY");
});

it("keeps a developer's explicitly inherited launcher in development", () => {
  const environment = backendEnv({ isPackaged: false, platform: "linux" });
  expect(environment.BIGBUD_LINUX_SANDBOX_BINARY).toBe("/tmp/untrusted-linux-sandbox");
  expect(environment.BIGBUD_WINDOWS_SANDBOX_BINARY).toBe("C:/untrusted/bigbud-windows-sandbox.exe");
});

it("locates the packaged launcher beside the bundled server on Linux and Windows only", () => {
  expect(resolvePackagedProviderSandboxPlan("linux", "/opt/bigbud/resources")?.binaryPath).toBe(
    linuxLauncher,
  );
  expect(resolvePackagedProviderSandboxPlan("win32", "C:/bigbud/resources")?.binaryPath).toBe(
    windowsLauncher,
  );
  expect(
    resolvePackagedProviderSandboxPlan("darwin", "/Applications/bigbud.app/Contents/Resources"),
  ).toBeNull();
});
