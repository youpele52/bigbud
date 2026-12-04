import { isAbsolute } from "node:path";
import type { TerminalHookLaunchRegistration } from "./terminalHookControl.client.ts";

const PREFIX = "BIGBUD_TERMINAL_HOOK_";

/**
 * Build only the provider child's launch spec from the native owner's argv. The owner may only
 * prepend options; the user's argv must survive unchanged. Never return credentials to the shell.
 */
export function terminalHookProviderLaunch(
  executable: string,
  args: readonly string[],
  environment: NodeJS.ProcessEnv,
  registration: TerminalHookLaunchRegistration,
) {
  const launchArgs = registration.launchArgs;
  if (!isAbsolute(executable) || !launchArgs || launchArgs.length <= args.length) return undefined;
  const tail = launchArgs.slice(launchArgs.length - args.length);
  if (tail.some((arg, index) => arg !== args[index])) return undefined;
  const env = Object.fromEntries(
    Object.entries(environment).filter(([key]) => !key.startsWith(PREFIX)),
  );
  return {
    executable,
    args: [...launchArgs],
    env: { ...env, ...registration.hookEnvironment },
  };
}
