import { describe, expect, it } from "vitest";

import type { OrchestrationThread } from "@bigbud/contracts";

import { BIGBUD_CAPABILITY_CATALOG } from "../../capabilities/BigbudCapabilityTracks.ts";
import {
  buildCapabilityAwareProviderInput,
  createProviderCapabilityContextState,
} from "./ProviderCommandReactorSessionOps.capabilityContext.ts";

const thread = {
  id: "thread-capability-context",
  title: "Capability context",
  runtimeMode: "full-access",
  modelSelection: { provider: "codex", model: "gpt-5" },
  activities: [],
} as unknown as OrchestrationThread;

const buildInput = (
  state: ReturnType<typeof createProviderCapabilityContextState>,
  memoryContext = "",
  agentBrowserPreference: "bigbud" | "system" = "bigbud",
) =>
  buildCapabilityAwareProviderInput({
    providerInputText: "User prompt",
    catalog: BIGBUD_CAPABILITY_CATALOG,
    thread,
    memoryContext,
    agentBrowserPreference,
    contextRole: "main",
    state,
  });

describe("provider capability context", () => {
  it.each(["codex", "claude", "copilot", "opencode"])(
    "makes Games available in the shared %s provider context",
    (provider) => {
      const providerThread = {
        ...thread,
        modelSelection: { provider, model: "test" },
      } as OrchestrationThread;
      const result = buildCapabilityAwareProviderInput({
        providerInputText: "Continue",
        catalog: BIGBUD_CAPABILITY_CATALOG,
        thread: providerThread,
        memoryContext: "",
        agentBrowserPreference: "bigbud",
        contextRole: "main",
        state: createProviderCapabilityContextState(),
      });
      expect(result).toContain("Games catalog in the left sidebar");
      expect(result).toContain("do not send unsolicited game suggestions");
    },
  );
  it("names the non-colliding OMP browser and desktop tools", () => {
    const result = buildCapabilityAwareProviderInput({
      provider: "ohMyPi",
      providerInputText: "User prompt",
      catalog: BIGBUD_CAPABILITY_CATALOG,
      thread,
      memoryContext: "",
      agentBrowserPreference: "bigbud",
      contextRole: "main",
      state: createProviderCapabilityContextState(),
    });
    expect(result).toContain("`bigbud_browser`");
    expect(result).toContain("`bigbud_computer_use`");
    expect(result).not.toContain("Use the `browser` tool for the bigbud browser.");
  });
  it("injects bigbud browser default and explicit override semantics", () => {
    const result = buildInput(createProviderCapabilityContextState());

    expect(result).toContain("Current default: bigbud browser.");
    expect(result).toContain("an explicit user request for the other browser always overrides it");
    expect(result).toContain("Use the `browser` tool for the bigbud browser.");
    expect(result).toContain('`surface: "desktop"` for the system default browser');
  });

  it("injects the system browser default", () => {
    const result = buildInput(createProviderCapabilityContextState(), "", "system");

    expect(result).toContain("Current default: system default browser.");
    expect(result).toContain("full-access runtime mode");
  });

  it("refreshes browser guidance when the live preference changes", () => {
    const state = createProviderCapabilityContextState();
    buildInput(state, "", "bigbud");

    const result = buildInput(state, "", "system");

    expect(result).toContain("<bigbud_capability_delta>");
    expect(result).toContain("agent browser preference changed");
    expect(result).toContain("Current default: system default browser.");
  });

  it("sends one LP and Skits on finalized human prompts 5, 10, and so on", () => {
    const state = createProviderCapabilityContextState();
    const prompts = Array.from({ length: 12 }, () => buildInput(state));

    expect(prompts[0]).toContain("<bigbud_capability_lp>");
    expect(prompts[0]).not.toContain("<bigbud_capability_skit>");
    expect(prompts[4]).toContain("<bigbud_capability_skit>");
    expect(prompts[9]).toContain("<bigbud_capability_skit>");
    expect(prompts[1]).not.toContain("<bigbud_capability_");
  });

  it("injects memory initially and only when its bounded content changes", () => {
    const state = createProviderCapabilityContextState();

    expect(buildInput(state, "Remember alpha.")).toContain("Remember alpha.");
    expect(buildInput(state, "Remember alpha.")).not.toContain("Remember alpha.");
    expect(buildInput(state, "Remember beta.")).toContain("Remember beta.");
    expect(buildInput(state, "Remember beta.")).not.toContain("Remember beta.");
  });

  it("starts an independent cadence after an epoch reset", () => {
    const firstEpoch = createProviderCapabilityContextState();
    Array.from({ length: 7 }, () => buildInput(firstEpoch));

    const secondEpoch = createProviderCapabilityContextState();
    expect(buildInput(secondEpoch)).toContain("<bigbud_capability_lp>");
    expect(Array.from({ length: 3 }, () => buildInput(secondEpoch))[2]).not.toContain(
      "<bigbud_capability_skit>",
    );
    expect(buildInput(secondEpoch)).toContain("<bigbud_capability_skit>");
  });

  it("refreshes the LP and memory after a provider compaction signal", () => {
    const state = createProviderCapabilityContextState();
    buildInput(state, "Remember alpha.");
    buildInput(state, "Remember alpha.");

    const compactedThread = {
      ...thread,
      activities: [{ id: "compaction-1", kind: "context-compaction" }],
    } as unknown as OrchestrationThread;
    const result = buildCapabilityAwareProviderInput({
      providerInputText: "After compaction",
      catalog: BIGBUD_CAPABILITY_CATALOG,
      thread: compactedThread,
      memoryContext: "Remember alpha.",
      agentBrowserPreference: "bigbud",
      contextRole: "main",
      state,
    });

    expect(result).toContain("<bigbud_capability_lp>");
    expect(result).toContain("Remember alpha.");
  });

  it("sends a bounded delta when MCP availability changes", () => {
    const state = createProviderCapabilityContextState();
    buildInput(state);
    state.lastMcpStatusActivityId = "mcp-status-1";
    const changedThread = {
      ...thread,
      activities: [{ id: "mcp-status-2", kind: "mcp.status.updated" }],
    } as unknown as OrchestrationThread;

    const result = buildCapabilityAwareProviderInput({
      providerInputText: "Use GitHub",
      catalog: BIGBUD_CAPABILITY_CATALOG,
      thread: changedThread,
      memoryContext: "",
      agentBrowserPreference: "bigbud",
      contextRole: "main",
      state,
    });

    expect(result).toContain("<bigbud_capability_delta>");
    expect(result).not.toContain("<bigbud_capability_skit>");
  });

  it("keeps 100-prompt LP and Skit overhead bounded", () => {
    const state = createProviderCapabilityContextState();
    const prompts = Array.from({ length: 100 }, () => buildInput(state));

    expect(prompts.filter((prompt) => prompt.includes("<bigbud_capability_lp>"))).toHaveLength(1);
    expect(prompts.filter((prompt) => prompt.includes("<bigbud_capability_skit>"))).toHaveLength(
      20,
    );
  });
});
