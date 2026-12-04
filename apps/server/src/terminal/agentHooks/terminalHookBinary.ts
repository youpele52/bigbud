import { isAbsolute } from "node:path";
import { resolveLocalWorkspaceWatchAgentBinary } from "../../remote-agent/localWorkspaceWatchAgent.binary.ts";

export function resolveTerminalHookBinary(
  environment: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const packaged = environment.BIGBUD_DESKTOP_PACKAGED === "1";
  const explicit = environment.BIGBUD_TERMINAL_HOOKS_BINARY?.trim();
  if (!packaged && explicit) return isAbsolute(explicit) ? explicit : undefined;
  const path = environment.BIGBUD_LOCAL_WORKSPACE_AGENT_BINARY?.trim();
  if (packaged && (!path || !isAbsolute(path))) return undefined;
  if (
    !packaged &&
    !path &&
    environment.BIGBUD_DESKTOP_PACKAGED !== "0" &&
    environment.BIGBUD_TERMINAL_HOOKS_ENABLED !== "1"
  )
    return undefined;
  try {
    return resolveLocalWorkspaceWatchAgentBinary({
      environment,
      searchFrom: packaged ? [] : [import.meta.dirname],
    });
  } catch {
    return undefined;
  }
}
