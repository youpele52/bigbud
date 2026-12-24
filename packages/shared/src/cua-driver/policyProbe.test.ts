import { describe, expect, it } from "vitest";

import {
  CUA_DRIVER_POLICY_PROBE_TOOL,
  classifyCuaDriverPolicyProbeResponse,
  cuaDriverPolicyProbeArguments,
  cuaDriverToolErrorText,
  isCuaDriverPolicyProbeDenial,
} from "./policyProbe";

const DENIED = "Permission denied: tool 'kill_app' is explicitly denied";
const USER_DENIED = "Permission denied: user policy: tool 'kill_app' is explicitly denied";
const toolError = (text: string) => ({ isError: true, content: [{ type: "text", text }] });

describe("cua-driver policy denial probe", () => {
  it("sends no kill target", () => {
    expect(CUA_DRIVER_POLICY_PROBE_TOOL).toBe("kill_app");
    expect(cuaDriverPolicyProbeArguments()).toEqual({});
    expect(cuaDriverPolicyProbeArguments()).not.toBe(cuaDriverPolicyProbeArguments());
  });

  it("accepts only the exact explicit-denial text", () => {
    expect(isCuaDriverPolicyProbeDenial(DENIED)).toBe(true);
    expect(isCuaDriverPolicyProbeDenial(USER_DENIED)).toBe(true);
    for (const message of [
      "Permission denied",
      `${DENIED}.`,
      ` ${DENIED}`,
      "Permission denied: tool 'kill_app' is not in the allowlist",
      "Permission denied: tool 'launch_app' is explicitly denied",
      "Unknown tool: kill_app",
      "Invalid arguments: missing field `name`",
      "Accessibility permission pending",
      "cua-driver MCP request 'tools/call' timed out.",
    ]) {
      expect(isCuaDriverPolicyProbeDenial(message), message).toBe(false);
    }
  });

  it("classifies tool-result denials like the desktop client reads them", () => {
    expect(classifyCuaDriverPolicyProbeResponse({ result: toolError(DENIED) })).toBe("denied");
    expect(classifyCuaDriverPolicyProbeResponse({ result: toolError(USER_DENIED) })).toBe("denied");
    // The first text block decides, exactly as `unwrapToolResult` does.
    expect(
      classifyCuaDriverPolicyProbeResponse({
        result: { isError: true, content: [{ type: "image" }, { type: "text", text: DENIED }] },
      }),
    ).toBe("denied");
    expect(
      classifyCuaDriverPolicyProbeResponse({
        result: {
          isError: true,
          content: [
            { type: "text", text: "killed" },
            { type: "text", text: DENIED },
          ],
        },
      }),
    ).toBe("not-denied");
  });

  it("classifies a JSON-RPC error by its message only", () => {
    expect(classifyCuaDriverPolicyProbeResponse({ error: { code: -32000, message: DENIED } })).toBe(
      "denied",
    );
    expect(
      classifyCuaDriverPolicyProbeResponse({
        error: { code: -32601, message: "Method not found" },
      }),
    ).toBe("not-denied");
    expect(classifyCuaDriverPolicyProbeResponse({ error: DENIED })).toBe("not-denied");
    expect(classifyCuaDriverPolicyProbeResponse({ error: null })).toBe("not-denied");
  });

  it("never treats success, generic errors or malformed results as a denial", () => {
    for (const result of [
      undefined,
      null,
      {},
      { content: [{ type: "text", text: DENIED }] },
      { isError: false, content: [{ type: "text", text: DENIED }] },
      { isError: true },
      { isError: true, content: [] },
      { isError: true, content: "Permission denied" },
      toolError("Permission denied"),
      toolError("kill_app failed: no target"),
    ]) {
      expect(classifyCuaDriverPolicyProbeResponse({ result }), JSON.stringify(result)).toBe(
        "not-denied",
      );
    }
    expect(cuaDriverToolErrorText({ isError: true, content: [{ text: 3 }] })).toBeNull();
  });
});
