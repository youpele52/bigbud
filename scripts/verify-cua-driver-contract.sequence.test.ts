import { describe, expect, it } from "vitest";

import { CUA_DRIVER_REQUIRED_TOOLS } from "@bigbud/shared/cua-driver/policy";

import { ContractRpcClient } from "./verify-cua-driver-contract.client.ts";
import { contractPolicyFor } from "./verify-cua-driver-contract.outcomes.ts";
import { runCuaDriverContractSequence } from "./verify-cua-driver-contract.sequence.ts";
import {
  contractDriverResponder,
  EXACT_DENIAL,
  fakeMcpProxy,
  toolResult,
} from "./verify-cua-driver-contract.test.helpers.ts";

const policy = contractPolicyFor("0.38.0");

function run(overrides: Parameters<typeof contractDriverResponder>[1] = {}) {
  const proxy = fakeMcpProxy(contractDriverResponder(CUA_DRIVER_REQUIRED_TOOLS, overrides));
  const captures = runCuaDriverContractSequence(
    new ContractRpcClient(proxy.child),
    policy,
    "bigbud-contract-test",
  );
  const toolCalls = () =>
    proxy.requests
      .filter((request) => request.method === "tools/call")
      .map((request) => request.params);
  return { captures, toolCalls };
}

describe("verify-cua-driver-contract sequence", () => {
  it("never calls the removed get_session_state and sends the probe with exactly {}", async () => {
    const { captures, toolCalls } = run();
    const result = await captures;
    expect(toolCalls().map((call) => call?.name)).toEqual([
      "health_report",
      "check_permissions",
      "start_session",
      "end_session",
      "kill_app",
    ]);
    expect(toolCalls().some((call) => call?.name === "get_session_state")).toBe(false);
    const probe = toolCalls().find((call) => call?.name === "kill_app");
    expect(probe).toEqual({ name: "kill_app", arguments: {} });
    expect(Object.keys(probe?.arguments as object)).toEqual([]);
    expect(result.denied).toEqual({ result: toolResult(EXACT_DENIAL, true) });
  });

  it("keeps a JSON-RPC error denial raw", async () => {
    const error = { code: -32000, message: EXACT_DENIAL };
    const { captures } = run({ kill_app: { error } });
    await expect(captures).resolves.toMatchObject({ denied: { error } });
  });

  it.each([
    ["start_session", { error: { code: -32000, message: "no session" } }],
    ["start_session", { result: toolResult("Session started", true) }],
    ["start_session", { result: "Session started" }],
    ["end_session", { result: toolResult("ended", true) }],
    ["end_session", { result: null }],
  ])("rejects a failed or malformed %s", async (tool, frame) => {
    const { captures, toolCalls } = run({ [tool]: frame });
    await expect(captures).rejects.toThrow(new RegExp(tool));
    expect(toolCalls().some((call) => call?.name === "kill_app")).toBe(false);
  });

  it("fails when the probe is not explicitly denied", async () => {
    const { captures } = run({
      kill_app: { result: toolResult("Permission denied: something else", true) },
    });
    await expect(captures).rejects.toThrow(/did not explicitly deny/);
  });

  it("fails when a required tool is missing", async () => {
    const { captures } = run({ "tools/list": { result: { tools: [{ name: "click" }] } } });
    await expect(captures).rejects.toThrow(/lacks required tools/);
  });

  it("fails on an unsupported negotiated protocol", async () => {
    const { captures } = run({
      initialize: { result: { protocolVersion: "2099-01-01", capabilities: {} } },
    });
    await expect(captures).rejects.toThrow(/unsupported MCP protocol/);
  });

  it("fails on a breaking input schema even when every name is listed", async () => {
    const tools = CUA_DRIVER_REQUIRED_TOOLS.map((name) => ({
      name,
      inputSchema: { type: "object", properties: {}, required: ["future_required"] },
    }));
    const { captures } = run({ "tools/list": { result: { tools } } });
    await expect(captures).rejects.toThrow(/incompatible input schema/);
  });

  it("runs the 0.76.3 candidate sequence with its own v2 tool list", async () => {
    const candidate = contractPolicyFor("0.76.3");
    const proxy = fakeMcpProxy(contractDriverResponder(candidate.requiredTools, {}, "0.76.3"));
    await expect(
      runCuaDriverContractSequence(new ContractRpcClient(proxy.child), candidate, "s"),
    ).resolves.toBeDefined();
    const called = proxy.requests.map((request) => String(request.params?.name ?? request.method));
    expect(called).not.toContain("get_session_state");
  });
});
