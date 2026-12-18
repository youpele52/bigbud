import { afterEach, expect, it, vi } from "vitest";
import { buildBackendChildEnvironment } from "./backendEnv";

vi.mock("../logging/logging", () => ({ backendChildEnv: () => ({ ...process.env }) }));

const oldProfile = process.env.BIGBUD_CUA_RELEASE_PROFILE;
afterEach(() => {
  if (oldProfile === undefined) delete process.env.BIGBUD_CUA_RELEASE_PROFILE;
  else process.env.BIGBUD_CUA_RELEASE_PROFILE = oldProfile;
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
