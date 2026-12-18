import { cuaDriverReleaseProfile } from "@bigbud/shared/cua-driver/policyProfile";
import { classifyCuaDriverPolicyProbeResponse } from "@bigbud/shared/cua-driver/policyProbe";
import type { CuaDriverKnownVersion } from "@bigbud/shared/cua-driver/release";

/** One raw JSON-RPC response: exactly the `result` or the `error` member, never stringified. */
export interface ContractRpcResponse {
  readonly result?: unknown;
  readonly error?: unknown;
}

export interface CuaDriverContractPolicy {
  readonly yaml: string;
  readonly requiredTools: ReadonlyArray<string>;
  /** Reject advertised tools outside the allowlist (releases with native evidence only). */
  readonly exclusive: boolean;
}

/**
 * The exact policy bytes and required tools of one release's shared profile:
 * v1 for 0.9.1/0.38.0, v2 (no `get_session_state` / `get_accessibility_tree`)
 * for the 0.76.3 candidate. Production clients use the same profile.
 */
export function contractPolicyFor(version: CuaDriverKnownVersion): CuaDriverContractPolicy {
  const { policy, advertisesOnlyAllowlist } = cuaDriverReleaseProfile(version);
  return {
    yaml: policy.yaml,
    requiredTools: policy.requiredTools,
    exclusive: advertisesOnlyAllowlist,
  };
}

export function assertRequiredTools(
  toolsList: unknown,
  requiredTools: ReadonlyArray<string>,
): void {
  const tools =
    toolsList && typeof toolsList === "object"
      ? (toolsList as Record<string, unknown>).tools
      : undefined;
  if (!Array.isArray(tools)) throw new Error("tools/list result has no tools array.");
  const names = new Set(
    tools.flatMap((tool) => {
      const name =
        tool && typeof tool === "object" ? (tool as Record<string, unknown>).name : undefined;
      return typeof name === "string" ? [name] : [];
    }),
  );
  const missing = requiredTools.filter((name) => !names.has(name));
  if (missing.length > 0) {
    throw new Error(`Cua Driver artifact lacks required tools: ${missing.join(", ")}.`);
  }
}

/** A non-error JSON-RPC result that is a plain object; any other shape throws. */
export function expectRpcResult(method: string, response: ContractRpcResponse): unknown {
  if (response.error !== undefined) {
    throw new Error(`${method} returned a JSON-RPC error: ${JSON.stringify(response.error)}`);
  }
  const result = response.result;
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    throw new Error(`${method} returned a malformed result.`);
  }
  return result;
}

/**
 * A tool call succeeded only when it returned a structural, non-error tool
 * result. Success is never inferred from prose in the content.
 */
export function expectToolSuccess(tool: string, response: ContractRpcResponse): unknown {
  const result = expectRpcResult(`tools/call ${tool}`, response);
  if ((result as Record<string, unknown>).isError === true) {
    throw new Error(`${tool} returned a tool error: ${JSON.stringify(result)}`);
  }
  return result;
}

/** Only the production classifier's exact explicit denial counts as enforcement. */
export function assertPolicyProbeDenied(response: ContractRpcResponse): void {
  if (classifyCuaDriverPolicyProbeResponse(response) !== "denied") {
    throw new Error(
      `Production policy did not explicitly deny the no-target probe: ${JSON.stringify(response)}`,
    );
  }
}

/** `--version` output must name the selected release as a whole token. */
export function assertBinaryVersion(output: string, version: CuaDriverKnownVersion): void {
  const tokens = output.split(/[\s,()]+/).map((token) => token.replace(/^v/, ""));
  if (!tokens.includes(version)) {
    throw new Error(`Downloaded binary reports '${output.trim()}', expected ${version}.`);
  }
}
