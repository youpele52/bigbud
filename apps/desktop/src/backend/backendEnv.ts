import { desktopMobileGatewayEnvironment } from "./mobileGatewayOwner";
import { resolveDesktopSshOwnerBinary } from "./backendEnv.sshOwner";
import { backendChildEnv } from "../logging/logging";
import { CUA_DRIVER_RELEASE_PROFILE_KEY } from "@bigbud/shared/cua-driver/runtimeProfile";

export function withBackendNodeOptions(
  env: NodeJS.ProcessEnv,
  backendMaxOldSpaceMb: number | null,
): NodeJS.ProcessEnv {
  if (!backendMaxOldSpaceMb) return env;
  const nextFlag = `--max-old-space-size=${backendMaxOldSpaceMb}`;
  const existingNodeOptions = env.NODE_OPTIONS?.trim();
  if (existingNodeOptions?.includes("--max-old-space-size=")) return env;
  return {
    ...env,
    NODE_OPTIONS: existingNodeOptions ? `${existingNodeOptions} ${nextFlag}` : nextFlag,
  };
}

export function buildBackendChildEnvironment(input: {
  readonly packagedBundledSkillsDir: string | null;
  readonly packagedBundledAgentsDir: string | null;
  readonly packagedWorkspaceAgentBinary: string | null;
  readonly packagedDesktopSupervisorBinary: string | null;
  /** packaged `ssh-owner/bin` locator; the server verifies the artifact itself. */
  readonly packagedSshOwnerBinary?: string | null;
  readonly computerUseRuntimeEnv: NodeJS.ProcessEnv;
  readonly backendNodeExecutable: string;
  readonly isPackaged: boolean;
  readonly backendMaxOldSpaceMb: number | null;
}): NodeJS.ProcessEnv {
  // Only the desktop's verified runtime may name a Driver release profile: an inherited value
  // would bind the server to a profile the running daemon was never verified against.
  const inherited = backendChildEnv();
  delete inherited[CUA_DRIVER_RELEASE_PROFILE_KEY];
  const environment = withBackendNodeOptions(
    {
      ...inherited,
      ...(input.packagedBundledSkillsDir
        ? { BIGBUD_BUNDLED_SKILLS_DIR: input.packagedBundledSkillsDir }
        : {}),
      ...(input.packagedBundledAgentsDir
        ? { BIGBUD_BUNDLED_AGENTS_DIR: input.packagedBundledAgentsDir }
        : {}),
      ...(input.packagedWorkspaceAgentBinary
        ? { BIGBUD_LOCAL_WORKSPACE_AGENT_BINARY: input.packagedWorkspaceAgentBinary }
        : {}),
      ...(input.packagedDesktopSupervisorBinary
        ? { BIGBUD_DESKTOP_SUPERVISOR_BINARY: input.packagedDesktopSupervisorBinary }
        : {}),
      ...input.computerUseRuntimeEnv,
      ...desktopMobileGatewayEnvironment(),
      BIGBUD_NODE_EXECUTABLE: input.backendNodeExecutable,
      BIGBUD_DESKTOP_PACKAGED: input.isPackaged ? "1" : "0",
      ELECTRON_RUN_AS_NODE: "1",
      BIGBUD_STARTUP_STATUS_FD: "4",
    },
    input.backendMaxOldSpaceMb,
  );
  if (input.isPackaged && !input.packagedWorkspaceAgentBinary) {
    delete environment.BIGBUD_LOCAL_WORKSPACE_AGENT_BINARY;
  }
  const sshOwnerBinary = resolveDesktopSshOwnerBinary({
    isPackaged: input.isPackaged,
    packagedBinary: input.packagedSshOwnerBinary ?? null,
    environment,
  });
  if (sshOwnerBinary) environment.BIGBUD_SSH_OWNER_BIN = sshOwnerBinary;
  else delete environment.BIGBUD_SSH_OWNER_BIN;
  delete environment.BIGBUD_SYSTEM_MONITOR_AGENT_ENDPOINT;
  delete environment.BIGBUD_SYSTEM_MONITOR_AGENT_TOKEN;
  return environment;
}
