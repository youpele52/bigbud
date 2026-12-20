import { desktopMobileGatewayEnvironment } from "./mobileGatewayOwner";
import { resolveDesktopSshOwnerBinary } from "./backendEnv.sshOwner";
import { applyProviderSandboxEnvironment } from "./backendEnv.providerSandbox";
import { backendChildEnv } from "../logging/logging";
import {
  CUA_DRIVER_DESKTOP_MANAGED_KEY,
  CUA_DRIVER_RELEASE_PROFILE_KEY,
} from "@bigbud/shared/cua-driver/runtimeProfile";

const DESKTOP_OWNED_CUA_KEYS = [
  CUA_DRIVER_RELEASE_PROFILE_KEY,
  CUA_DRIVER_DESKTOP_MANAGED_KEY,
  "BIGBUD_CUA_DRIVER_PATH",
  "BIGBUD_CUA_ENDPOINT",
  "BIGBUD_CUA_DRIVER_SOCKET",
] as const;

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
  /** packaged `provider-sandbox/bin` launcher (Linux and Windows only). */
  readonly packagedProviderSandboxBinary?: string | null;
  /** Host platform; injectable for tests. Defaults to `process.platform`. */
  readonly platform?: NodeJS.Platform;
  readonly computerUseRuntimeEnv: NodeJS.ProcessEnv;
  readonly backendNodeExecutable: string;
  readonly isPackaged: boolean;
  readonly backendMaxOldSpaceMb: number | null;
}): NodeJS.ProcessEnv {
  // Only the desktop's verified runtime may name a Driver, endpoint or release profile: an
  // inherited value would bind the server to a daemon or profile that was never verified (or,
  // with the daemon down, let a desktop-managed backend reach some other driver).
  const inherited = backendChildEnv();
  for (const key of DESKTOP_OWNED_CUA_KEYS) delete inherited[key];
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
  applyProviderSandboxEnvironment({
    environment,
    isPackaged: input.isPackaged,
    packagedBinary: input.packagedProviderSandboxBinary ?? null,
    platform: input.platform ?? process.platform,
  });
  delete environment.BIGBUD_SYSTEM_MONITOR_AGENT_ENDPOINT;
  delete environment.BIGBUD_SYSTEM_MONITOR_AGENT_TOKEN;
  return environment;
}
