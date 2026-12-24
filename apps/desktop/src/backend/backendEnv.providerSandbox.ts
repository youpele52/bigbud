const PROVIDER_SANDBOX_KEYS = {
  linux: "BIGBUD_LINUX_SANDBOX_BINARY",
  win32: "BIGBUD_WINDOWS_SANDBOX_BINARY",
} as const;

/**
 * Names the provider sandbox launcher for the backend's start-up probe (Linux and Windows only;
 * macOS uses Seatbelt and never gets either variable from the desktop).
 *
 * - Packaged: both variables are always cleared first, because an inherited value must never
 *   name a launcher the build did not stage and verify. Only the staged launcher is exported.
 * - Development: an explicitly inherited value is kept so a local Cargo build can be probed.
 */
export function applyProviderSandboxEnvironment(input: {
  readonly environment: NodeJS.ProcessEnv;
  readonly isPackaged: boolean;
  readonly packagedBinary: string | null;
  readonly platform: NodeJS.Platform;
}): void {
  if (!input.isPackaged) return;
  for (const key of Object.values(PROVIDER_SANDBOX_KEYS)) delete input.environment[key];
  if (!input.packagedBinary) return;
  if (input.platform === "linux" || input.platform === "win32") {
    input.environment[PROVIDER_SANDBOX_KEYS[input.platform]] = input.packagedBinary;
  }
}
