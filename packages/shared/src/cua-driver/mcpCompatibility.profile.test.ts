import * as FS from "node:fs";
import { describe, expect, it } from "vitest";

import { validateCuaDriverMcpTools, type CuaDriverMcpToolExpectation } from "./mcpCompatibility";
import { cuaDriverReleaseProfile } from "./policyProfile";

type Tool = { name: string; inputSchema: Record<string, unknown> };

/** Captured 0.38.0 live schemas, the only real schema evidence available offline. */
function captured038(): Tool[] {
  const captured = JSON.parse(
    FS.readFileSync(
      new URL(
        "../../../../scripts/fixtures/cua-driver/0.38.0/live-schema.darwin.json",
        import.meta.url,
      ),
      "utf8",
    ),
  ) as { tools: Record<string, { inputSchema: Record<string, unknown> }> };
  return Object.entries(captured.tools).map(([name, tool]) => ({
    name,
    inputSchema: tool.inputSchema,
  }));
}

const candidate = cuaDriverReleaseProfile("0.76.3").policy;
/**
 * `exclusive` matches the release profile: the 0.76.3 darwin-arm64 capture
 * (`scripts/fixtures/cua-driver/0.76.3/darwin-arm64/tools-list.json`) lists
 * exactly the 15 policy v2 tools.
 */
const CANDIDATE: CuaDriverMcpToolExpectation = {
  requiredTools: candidate.requiredTools as CuaDriverMcpToolExpectation["requiredTools"],
  exclusive: true,
};

/**
 * Synthetic candidate inventory: the policy-filtered list a 0.76.3 daemon is
 * expected to advertise (removed tools gone, nothing outside the allowlist).
 * Live 0.76.3 schemas replace this only after approved native qualification.
 */
function syntheticCandidate(): { tools: Tool[] } {
  const allowed = new Set(candidate.requiredTools);
  return { tools: captured038().filter((tool) => allowed.has(tool.name)) };
}

describe("per-profile MCP tool inventory", () => {
  it("makes the current legacy check fail on the candidate for the expected reason", () => {
    expect(() => validateCuaDriverMcpTools(syntheticCandidate())).toThrow(
      "incompatible input schema for get_session_state: Error: missing or duplicate tool",
    );
  });

  it("accepts the candidate inventory under the candidate profile", () => {
    const inventory = syntheticCandidate();
    expect(inventory.tools).toHaveLength(15);
    expect(() => validateCuaDriverMcpTools(inventory, CANDIDATE)).not.toThrow();
  });

  it.each([
    "get_session",
    "escalate_session",
    "get_session_state",
    "get_accessibility_tree",
    "kill_app",
    "run_steps",
    "page",
  ])("rejects an unexpectedly advertised %s under the candidate profile", (extra) => {
    const inventory = syntheticCandidate();
    inventory.tools.push({ name: extra, inputSchema: { type: "object", properties: {} } });
    expect(() => validateCuaDriverMcpTools(inventory, CANDIDATE)).toThrow(
      `advertised tools outside the policy: ${extra}`,
    );
  });

  it.each(candidate.requiredTools)("rejects a candidate inventory missing %s", (missing) => {
    const inventory = syntheticCandidate();
    inventory.tools = inventory.tools.filter((tool) => tool.name !== missing);
    expect(() => validateCuaDriverMcpTools(inventory, CANDIDATE)).toThrow(
      `incompatible input schema for ${missing}`,
    );
  });

  it("rejects duplicated or unnamed tools under every profile", () => {
    for (const expectation of [undefined, CANDIDATE]) {
      const duplicated = syntheticCandidate();
      duplicated.tools.push({ ...duplicated.tools[0]! });
      expect(() => validateCuaDriverMcpTools(duplicated, expectation)).toThrow("more than once");
      const unnamed = syntheticCandidate();
      unnamed.tools.push({ name: "", inputSchema: { type: "object" } });
      expect(() => validateCuaDriverMcpTools(unnamed, expectation)).toThrow("unnamed tool");
    }
  });

  it("still rejects breaking schema changes on a retained candidate tool", () => {
    const inventory = syntheticCandidate();
    const scroll = inventory.tools.find((tool) => tool.name === "scroll")!;
    (scroll.inputSchema.properties as Record<string, unknown>).amount = {
      type: "integer",
      minimum: 1,
      maximum: 10,
    };
    expect(() => validateCuaDriverMcpTools(inventory, CANDIDATE)).toThrow(
      "incompatible input schema for scroll",
    );
  });

  // The default now also rejects duplicated or unnamed tools anywhere (deliberate tightening).
  it("keeps the legacy default non-exclusive for the captured 0.38.0 inventory", () => {
    const inventory = { tools: captured038() };
    expect(() => validateCuaDriverMcpTools(inventory)).not.toThrow();
  });
});

describe("0.76.3 source-derived live schemas", () => {
  function candidateLive(): { tools: Tool[] } {
    const live = JSON.parse(
      FS.readFileSync(
        new URL(
          "../../../../scripts/fixtures/cua-driver/0.76.3/live-schema.darwin.json",
          import.meta.url,
        ),
        "utf8",
      ),
    ) as { tools: Record<string, { inputSchema: Record<string, unknown> }> };
    return {
      tools: Object.entries(live.tools).map(([name, tool]) => ({
        name,
        inputSchema: tool.inputSchema,
      })),
    };
  }

  it("pass the strict candidate check, including every reviewed argument map", () => {
    expect(() => validateCuaDriverMcpTools(candidateLive(), CANDIDATE)).not.toThrow();
  });

  it("still fail the legacy profile for the removed tools", () => {
    expect(() => validateCuaDriverMcpTools(candidateLive())).toThrow("get_session_state");
  });

  it("match the native 0.76.3 capture exactly, which advertises only the allowlist", () => {
    const capture = JSON.parse(
      FS.readFileSync(
        new URL(
          "../../../../scripts/fixtures/cua-driver/0.76.3/darwin-arm64/tools-list.json",
          import.meta.url,
        ),
        "utf8",
      ),
    ) as { tools: Array<{ name: string; inputSchema: unknown }> };
    expect(capture.tools.map((tool) => tool.name).toSorted()).toEqual(
      [...candidate.requiredTools].toSorted(),
    );
    const live = Object.fromEntries(capture.tools.map((tool) => [tool.name, tool.inputSchema]));
    for (const tool of candidateLive().tools) expect(live[tool.name]).toEqual(tool.inputSchema);
    expect(cuaDriverReleaseProfile("0.76.3").advertisesOnlyAllowlist).toBe(true);
    expect(() => validateCuaDriverMcpTools(capture, CANDIDATE)).not.toThrow();
  });
});
