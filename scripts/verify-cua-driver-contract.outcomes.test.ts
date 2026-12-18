import { describe, expect, it } from "vitest";

import {
  CUA_DRIVER_POLICY_YAML,
  CUA_DRIVER_REQUIRED_TOOLS,
} from "@bigbud/shared/cua-driver/policy";
import { cuaDriverReleaseProfile } from "@bigbud/shared/cua-driver/policyProfile";

import {
  assertBinaryVersion,
  assertPolicyProbeDenied,
  assertRequiredTools,
  contractPolicyFor,
  expectToolSuccess,
} from "./verify-cua-driver-contract.outcomes.ts";
import { EXACT_DENIAL, toolResult } from "./verify-cua-driver-contract.test.helpers.ts";

describe("contractPolicyFor", () => {
  it("returns the production policy bytes and required tools for qualified versions", () => {
    for (const version of ["0.9.1", "0.38.0"] as const) {
      expect(contractPolicyFor(version)).toEqual({
        yaml: CUA_DRIVER_POLICY_YAML,
        requiredTools: CUA_DRIVER_REQUIRED_TOOLS,
        exclusive: false,
      });
    }
  });

  it("uses the candidate's v2 profile for 0.76.3, without removed tools", () => {
    const policy = contractPolicyFor("0.76.3");
    expect(policy.yaml).toBe(cuaDriverReleaseProfile("0.76.3").policy.yaml);
    expect(policy.yaml).not.toBe(CUA_DRIVER_POLICY_YAML);
    expect(policy.requiredTools).toHaveLength(15);
    expect(policy.requiredTools).not.toContain("get_session_state");
    expect(policy.requiredTools).not.toContain("get_accessibility_tree");
    expect(policy.yaml).toContain("    - kill_app\n");
  });
});

describe("policy probe denial", () => {
  it("accepts the exact denial as a tool result and as a JSON-RPC error", () => {
    expect(() => assertPolicyProbeDenied({ result: toolResult(EXACT_DENIAL, true) })).not.toThrow();
    expect(() =>
      assertPolicyProbeDenied({
        result: toolResult(
          `Permission denied: user policy: tool 'kill_app' is explicitly denied`,
          true,
        ),
      }),
    ).not.toThrow();
    expect(() =>
      assertPolicyProbeDenied({ error: { code: -32000, message: EXACT_DENIAL } }),
    ).not.toThrow();
  });

  it.each([
    ["a generic tool error", { result: toolResult("Something failed", true) }],
    [
      "a 'Permission denied' substring",
      { result: toolResult(`Error: ${EXACT_DENIAL} (and more)`, true) },
    ],
    ["the denial text without isError", { result: toolResult(EXACT_DENIAL) }],
    ["an unknown tool", { error: { code: -32601, message: "Unknown tool: kill_app" } }],
    ["invalid arguments", { error: { code: -32602, message: "missing field `name`" } }],
    ["a timeout", { error: { code: -32001, message: "Request timed out" } }],
    ["a stringified error", { error: JSON.stringify({ message: EXACT_DENIAL }) }],
    ["a success", { result: toolResult("killed") }],
  ])("rejects %s", (_label, response) => {
    expect(() => assertPolicyProbeDenied(response)).toThrow(/did not explicitly deny/);
  });
});

describe("session results", () => {
  it("accepts only a structural, non-error object", () => {
    expect(expectToolSuccess("start_session", { result: toolResult("ok") })).toEqual(
      toolResult("ok"),
    );
  });

  it.each([
    ["a JSON-RPC error", { error: { message: "nope" } }],
    ["an isError result", { result: toolResult("session started", true) }],
    ["a null result", { result: null }],
    ["a string result", { result: "session started" }],
    ["an array result", { result: [] }],
    ["a missing result", {}],
  ])("rejects %s", (_label, response) => {
    expect(() => expectToolSuccess("end_session", response)).toThrow(/end_session/);
  });
});

describe("tools and binary version", () => {
  it("names every missing required tool", () => {
    expect(() =>
      assertRequiredTools({ tools: [{ name: "click" }] }, ["click", "drag", "scroll"]),
    ).toThrow(/lacks required tools: drag, scroll/);
    expect(() => assertRequiredTools({}, ["click"])).toThrow(/no tools array/);
  });

  it("requires the selected version as a whole token", () => {
    expect(() => assertBinaryVersion("cua-driver 0.38.0\n", "0.38.0")).not.toThrow();
    expect(() => assertBinaryVersion("cua-driver v0.9.1", "0.9.1")).not.toThrow();
    expect(() => assertBinaryVersion("cua-driver 0.38.01", "0.38.0")).toThrow(/expected 0\.38\.0/);
    expect(() => assertBinaryVersion("cua-driver 0.9.1", "0.38.0")).toThrow();
  });
});
