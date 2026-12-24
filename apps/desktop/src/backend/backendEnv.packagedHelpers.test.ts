import { afterEach, expect, it, vi } from "vitest";
import { buildBackendChildEnvironment } from "./backendEnv";

vi.mock("../logging/logging", () => ({ backendChildEnv: () => ({ ...process.env }) }));

afterEach(() => {
  vi.unstubAllEnvs();
});

it("preserves V2 shared-service discovery context and packaged helper paths", () => {
  vi.stubEnv("XDG_STATE_HOME", "/home/tester/state");
  vi.stubEnv("PATH", "/home/tester/.local/bin:/usr/bin");

  const environment = buildBackendChildEnvironment({
    packagedBundledSkillsDir: "/resources/server/bundled-skills",
    packagedBundledAgentsDir: "/resources/server/bundled-agents",
    packagedWorkspaceAgentBinary: "/resources/server/workspace-agent/bin/bigbud-remote-agent",
    packagedDesktopSupervisorBinary:
      "/resources/server/delivery-supervisor/bin/bigbud-desktop-supervisor",
    packagedSshOwnerBinary: "/resources/server/ssh-owner/bin/bigbud-ssh-owner",
    computerUseRuntimeEnv: {},
    backendNodeExecutable: "/app/bigbud",
    isPackaged: true,
    backendMaxOldSpaceMb: null,
  });

  expect(environment.XDG_STATE_HOME).toBe("/home/tester/state");
  expect(environment.PATH).toBe("/home/tester/.local/bin:/usr/bin");
  expect(environment.BIGBUD_BUNDLED_SKILLS_DIR).toBe("/resources/server/bundled-skills");
  expect(environment.BIGBUD_BUNDLED_AGENTS_DIR).toBe("/resources/server/bundled-agents");
  expect(environment.BIGBUD_LOCAL_WORKSPACE_AGENT_BINARY).toBe(
    "/resources/server/workspace-agent/bin/bigbud-remote-agent",
  );
  expect(environment.BIGBUD_DESKTOP_SUPERVISOR_BINARY).toBe(
    "/resources/server/delivery-supervisor/bin/bigbud-desktop-supervisor",
  );
  expect(environment.BIGBUD_SSH_OWNER_BIN).toBe("/resources/server/ssh-owner/bin/bigbud-ssh-owner");
});
