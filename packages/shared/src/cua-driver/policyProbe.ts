/**
 * The no-target policy denial probe shared by managed activation and the
 * contract harness, so both accept exactly the same evidence. No app name or
 * PID is ever sent: even a policy-ignoring Driver receives no kill target.
 */
export const CUA_DRIVER_POLICY_PROBE_TOOL = "kill_app";

export function cuaDriverPolicyProbeArguments(): Record<string, never> {
  return {};
}

const POLICY_PROBE_DENIAL =
  /^Permission denied: (?:user policy: )?tool 'kill_app' is explicitly denied$/;

/**
 * Only the Driver's explicit-denial text counts. Unknown tools, invalid
 * arguments, pending permissions, timeouts or any other error are not
 * evidence that the policy is enforced.
 */
export function isCuaDriverPolicyProbeDenial(message: string): boolean {
  return POLICY_PROBE_DENIAL.test(message);
}

/** The first text block of an `isError: true` tool result, as the desktop client reads it. */
export function cuaDriverToolErrorText(result: unknown): string | null {
  if (!result || typeof result !== "object") return null;
  const record = result as Record<string, unknown>;
  if (record.isError !== true || !Array.isArray(record.content)) return null;
  for (const entry of record.content) {
    if (entry && typeof entry === "object") {
      const text = (entry as Record<string, unknown>).text;
      if (typeof text === "string") return text;
    }
  }
  return null;
}

export type CuaDriverPolicyProbeOutcome = "denied" | "not-denied";

/** Classify one raw JSON-RPC response (`result` or `error`) to the probe call. */
export function classifyCuaDriverPolicyProbeResponse(response: {
  readonly result?: unknown;
  readonly error?: unknown;
}): CuaDriverPolicyProbeOutcome {
  if (response.error !== undefined) {
    const message =
      response.error && typeof response.error === "object"
        ? (response.error as Record<string, unknown>).message
        : undefined;
    return typeof message === "string" && isCuaDriverPolicyProbeDenial(message)
      ? "denied"
      : "not-denied";
  }
  const text = cuaDriverToolErrorText(response.result);
  return text !== null && isCuaDriverPolicyProbeDenial(text) ? "denied" : "not-denied";
}
