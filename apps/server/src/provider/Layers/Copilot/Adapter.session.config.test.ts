import { ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import { FULL_ACCESS_AUTO_APPROVE_AFTER_MS } from "@bigbud/shared/approvals";
import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PermissionHandlerInvocation, PermissionRequest } from "@microsoft/copilot-sdk";
import { buildSessionConfig, type CopilotSessionOverrides } from "./Adapter.session.config.ts";
import type { PendingApprovalRequest } from "./Adapter.types.ts";

afterEach(() => vi.useRealTimers());

function setup(
  runtimeMode: "full-access" | "approval-required",
  extra: Partial<Parameters<typeof buildSessionConfig>[0]> = {},
) {
  const pendingApprovals = new Map<string, PendingApprovalRequest>();
  const opened: unknown[] = [];
  const config = buildSessionConfig({
    threadId: ThreadId.make("managed"),
    runtimeMode,
    pendingApprovals,
    pendingUserInputs: new Map(),
    activeTurnId: () => undefined,
    stoppedRef: { stopped: false },
    emit: () => Effect.void,
    makeSyntheticEvent: (_id, _type, payload) => {
      opened.push(payload);
      return Effect.succeed({} as never);
    },
    ...extra,
  });
  return { config, pendingApprovals, opened };
}

const allowed: PermissionHandlerInvocation = { sessionId: "test", hostAutoApprovalAllowed: true };

it("never schedules managed-policy auto approval in full-access mode", async () => {
  vi.useFakeTimers();
  const { config, pendingApprovals, opened } = setup("full-access");
  const response = config.permissions!.onRequest!(
    { kind: "read", managedApprovalRequired: true } as PermissionRequest,
    allowed,
  );
  await vi.advanceTimersByTimeAsync(60_000);
  expect(pendingApprovals.size).toBe(1);
  expect(opened[0]).not.toHaveProperty("autoApproveAfterMs");
  expect(opened[0]).toHaveProperty("sessionApprovalAvailable", false);
  pendingApprovals.values().next().value!.resolve({ kind: "approve-once" });
  await expect(response).resolves.toEqual({ kind: "approve-once" });
});

describe("SDK v2 approval policy", () => {
  it("auto-approves in full-access mode only when the runtime allows host settlement", async () => {
    vi.useFakeTimers();
    const { config, pendingApprovals, opened } = setup("full-access");
    const response = config.permissions!.onRequest!({ kind: "read" } as PermissionRequest, allowed);
    expect(opened[0]).toHaveProperty("autoApproveAfterMs", FULL_ACCESS_AUTO_APPROVE_AFTER_MS);
    await vi.advanceTimersByTimeAsync(FULL_ACCESS_AUTO_APPROVE_AFTER_MS);
    await expect(response).resolves.toEqual({ kind: "approve-once" });
    expect(pendingApprovals.size).toBe(0);
  });

  it.each([
    ["absent", { sessionId: "test" }],
    ["forbidden", { sessionId: "test", hostAutoApprovalAllowed: false }],
  ] as const)("treats a %s host approval policy as not allowed", async (_label, invocation) => {
    vi.useFakeTimers();
    const { config, pendingApprovals, opened } = setup("full-access");
    void config.permissions!.onRequest!({ kind: "read" } as PermissionRequest, invocation);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(opened[0]).not.toHaveProperty("autoApproveAfterMs");
    expect(pendingApprovals.size).toBe(1);
  });

  it("never auto-approves outside full-access mode", async () => {
    vi.useFakeTimers();
    const { config, pendingApprovals } = setup("approval-required");
    void config.permissions!.onRequest!({ kind: "read" } as PermissionRequest, allowed);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(pendingApprovals.size).toBe(1);
  });
});

describe("SDK v2 session option shape", () => {
  it("sets every changed default explicitly and keeps no v1 root options", () => {
    const { config } = setup("approval-required", {
      cwd: "/work",
      modelSelection: {
        provider: "copilot",
        model: "gpt-5.5",
        options: { reasoningEffort: "high" },
      },
    });
    expect(config.model).toBe("gpt-5.5");
    expect(config.workingDirectory).toBe("/work");
    expect(config.inference).toEqual({ reasoningEffort: "high" });
    expect(config.events).toEqual({ streaming: true });
    expect(config.state?.infiniteSessions).toEqual({ enabled: true });
    expect(config.permissions?.onRequest).toBeTypeOf("function");
    expect(config.interaction?.onUserInputRequest).toBeTypeOf("function");
    expect(config.systemMessage?.mode).toBe("append");
    for (const key of [
      "reasoningEffort",
      "streaming",
      "onPermissionRequest",
      "onUserInputRequest",
      "excludedTools",
      "mcpServers",
      "createSessionFsProvider",
      "infiniteSessions",
    ]) {
      expect(config).not.toHaveProperty(key);
    }
  });

  it("layers tool, MCP, state and system-message overrides into their v2 groups", () => {
    const createSessionFsProvider = vi.fn();
    const overrides: CopilotSessionOverrides = {
      tools: { definitions: [], excludedTools: ["read_bash"] },
      mcp: { servers: {} },
      state: { createSessionFsProvider },
      systemMessage: { mode: "append", content: "remote workspace mode" },
    };
    const { config } = setup("approval-required", { sessionConfigOverrides: overrides });
    expect(config.tools).toEqual({ definitions: [], excludedTools: ["read_bash"] });
    expect(config.mcp).toEqual({ servers: {} });
    expect(config.state).toEqual({ createSessionFsProvider, infiniteSessions: { enabled: true } });
    expect(config.systemMessage?.content).toContain("remote workspace mode");
    expect(config).not.toHaveProperty("inference");
  });
});
