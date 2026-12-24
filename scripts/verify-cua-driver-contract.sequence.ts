import {
  validateCuaDriverMcpProtocol,
  validateCuaDriverMcpTools,
} from "@bigbud/shared/cua-driver/mcpCompatibility";
import {
  CUA_DRIVER_POLICY_PROBE_TOOL,
  cuaDriverPolicyProbeArguments,
} from "@bigbud/shared/cua-driver/policyProbe";

import type { ContractRpcClient } from "./verify-cua-driver-contract.client.ts";
import {
  assertPolicyProbeDenied,
  assertRequiredTools,
  expectRpcResult,
  expectToolSuccess,
  type ContractRpcResponse,
  type CuaDriverContractPolicy,
} from "./verify-cua-driver-contract.outcomes.ts";

export interface CuaDriverContractCaptures {
  readonly toolsList: unknown;
  readonly health: unknown;
  readonly permissions: unknown;
  readonly startSession: unknown;
  readonly endSession: unknown;
  /** The raw probe response (`result` or `error`), kept exactly as received. */
  readonly denied: ContractRpcResponse;
}

const callTool = (client: ContractRpcClient, name: string, args: Record<string, unknown>) =>
  client.request("tools/call", { name, arguments: args });

/**
 * The MCP call sequence against an already running proxy. Every step is
 * validated structurally; the removed `get_session_state` is never called and
 * the policy probe never names a target.
 */
export async function runCuaDriverContractSequence(
  client: ContractRpcClient,
  policy: CuaDriverContractPolicy,
  session: string,
): Promise<CuaDriverContractCaptures> {
  const initialized = expectRpcResult(
    "initialize",
    await client.request("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "bigbud-contract-harness", version: "1.0.0" },
    }),
  );
  // The same protocol and per-profile schema checks the desktop and server clients apply.
  validateCuaDriverMcpProtocol(initialized);
  client.notify("notifications/initialized");
  const toolsList = expectRpcResult("tools/list", await client.request("tools/list"));
  assertRequiredTools(toolsList, policy.requiredTools);
  validateCuaDriverMcpTools(toolsList, {
    requiredTools: policy.requiredTools,
    exclusive: policy.exclusive,
  });
  const health = expectToolSuccess("health_report", await callTool(client, "health_report", {}));
  const permissions = expectToolSuccess(
    "check_permissions",
    await callTool(client, "check_permissions", { prompt: false }),
  );
  const startSession = expectToolSuccess(
    "start_session",
    await callTool(client, "start_session", { session, capture_scope: "auto" }),
  );
  const endSession = expectToolSuccess(
    "end_session",
    await callTool(client, "end_session", { session }),
  );
  const denied = await callTool(
    client,
    CUA_DRIVER_POLICY_PROBE_TOOL,
    cuaDriverPolicyProbeArguments(),
  );
  assertPolicyProbeDenied(denied);
  if (client.protocolFailure) throw client.protocolFailure;
  return { toolsList, health, permissions, startSession, endSession, denied };
}
