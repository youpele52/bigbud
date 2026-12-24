import { afterEach, expect, it, vi } from "vitest";
import { buildBackendChildEnvironment } from "./backendEnv";

vi.mock("../logging/logging", () => ({ backendChildEnv: () => ({ ...process.env }) }));

const OWNED_KEYS = [
  "BIGBUD_CUA_RELEASE_PROFILE",
  "BIGBUD_CUA_DESKTOP_MANAGED",
  "BIGBUD_CUA_DRIVER_PATH",
  "BIGBUD_CUA_ENDPOINT",
  "BIGBUD_CUA_DRIVER_SOCKET",
] as const;
const saved = Object.fromEntries(OWNED_KEYS.map((key) => [key, process.env[key]]));
afterEach(() => {
  for (const key of OWNED_KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});

function build(computerUseRuntimeEnv: NodeJS.ProcessEnv) {
  return buildBackendChildEnvironment({
    packagedBundledSkillsDir: null,
    packagedBundledAgentsDir: null,
    packagedWorkspaceAgentBinary: null,
    packagedDesktopSupervisorBinary: null,
    computerUseRuntimeEnv,
    backendNodeExecutable: process.execPath,
    isPackaged: false,
    backendMaxOldSpaceMb: null,
  });
}

it("never forwards a Driver release profile inherited from the desktop's own environment", () => {
  process.env.BIGBUD_CUA_RELEASE_PROFILE = "0.76.3";
  expect(build({}).BIGBUD_CUA_RELEASE_PROFILE).toBeUndefined();
  expect(build({ BIGBUD_CUA_DRIVER_PATH: "/cua" }).BIGBUD_CUA_RELEASE_PROFILE).toBeUndefined();
});

it("forwards the profile the verified desktop runtime selected", () => {
  process.env.BIGBUD_CUA_RELEASE_PROFILE = "0.76.3";
  expect(build({ BIGBUD_CUA_RELEASE_PROFILE: "0.38.0" }).BIGBUD_CUA_RELEASE_PROFILE).toBe("0.38.0");
});

it("never forwards an inherited driver, endpoint or desktop-managed marker", () => {
  for (const key of OWNED_KEYS) process.env[key] = "inherited";
  const env = build({ BIGBUD_CUA_DESKTOP_MANAGED: "1" });
  expect(env.BIGBUD_CUA_DESKTOP_MANAGED).toBe("1");
  for (const key of OWNED_KEYS.filter((key) => key !== "BIGBUD_CUA_DESKTOP_MANAGED")) {
    expect(env[key]).toBeUndefined();
  }
  expect(build({ BIGBUD_CUA_ENDPOINT: "/run/cua.sock" }).BIGBUD_CUA_ENDPOINT).toBe("/run/cua.sock");
});
