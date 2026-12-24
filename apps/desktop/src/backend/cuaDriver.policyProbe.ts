import {
  CUA_DRIVER_POLICY_PROBE_TOOL,
  cuaDriverPolicyProbeArguments,
  isCuaDriverPolicyProbeDenial,
} from "@bigbud/shared/cua-driver/policyProbe";

import { callCuaDriverTool } from "./cuaDriver.mcpClient";

/** Calls one tool on a caller-chosen client. */
export type CuaDriverPolicyProbeCall = (
  toolName: string,
  args: Record<string, unknown>,
) => Promise<unknown>;

/**
 * Send the no-target probe through `call` and require the exact explicit
 * denial. No app name or PID: even a policy-ignoring driver receives no kill
 * target. The activation probe passes its disposable session here.
 */
export async function confirmCuaDriverPolicyDenial(call: CuaDriverPolicyProbeCall): Promise<void> {
  try {
    await call(CUA_DRIVER_POLICY_PROBE_TOOL, cuaDriverPolicyProbeArguments());
  } catch (error) {
    if (error instanceof Error && isCuaDriverPolicyProbeDenial(error.message)) return;
    throw new Error(
      `Computer Use runtime did not confirm policy denial of kill_app: ${String(error)}`,
      { cause: error },
    );
  }
  throw new Error("Computer Use runtime policy did not deny the activation probe.");
}

/** The same probe on the shared desktop client (live daemon startup). */
export function validateCuaDriverPolicyEnforcement(
  binaryPath: string,
  options: { socketPath: string; environment: NodeJS.ProcessEnv; timeoutMs?: number },
): Promise<void> {
  return confirmCuaDriverPolicyDenial((toolName, args) =>
    callCuaDriverTool(binaryPath, toolName, args, { ...options, allowUnadvertisedTool: true }),
  );
}
