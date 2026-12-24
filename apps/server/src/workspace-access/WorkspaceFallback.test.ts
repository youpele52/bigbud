import { DEFAULT_SERVER_SETTINGS } from "@bigbud/contracts/core/settings.ts";
import { MessageId, ProjectId, type OrchestrationThread } from "@bigbud/contracts";
import type { ChatAttachment } from "@bigbud/contracts/orchestration/orchestration.attachments.ts";
import type { ProviderKind } from "@bigbud/contracts/orchestration/orchestration.provider.ts";
import type { WorkspaceDestinationCandidate } from "@bigbud/contracts/orchestration/orchestration.workspaceDestination.ts";
import { Effect, Option } from "effect";
import { describe, expect, it, vi } from "vitest";

import {
  callerProjectId,
  callerThread,
  callerThreadId,
  makeSystem,
  targetProjectId,
} from "../orchestration-tools/ThreadOrchestrationTools.createThread.test.helpers.ts";
import {
  messageEvent,
  turnStartEvent,
} from "../orchestration-tools/ThreadCoordinationConfirmation.test.helpers.ts";
import { makeWorkspaceFallback } from "./WorkspaceFallback.ts";
import type { WorkspaceRouteSupport } from "./WorkspaceRouteSupport.ts";

const messageId = MessageId.make("message-1");
const otherProjectId = ProjectId.make("other-project");
const candidate = (
  projectId: ProjectId,
  title: string,
  extra: Partial<WorkspaceDestinationCandidate> = {},
): WorkspaceDestinationCandidate => ({
  projectId,
  title,
  executionTargetId: "local",
  workspaceRoot: `/workspaces/${title}`,
  status: "available",
  ...extra,
});
const defaultCandidates = [
  candidate(targetProjectId, "Target"),
  candidate(otherProjectId, "Atlas"),
  candidate(callerProjectId, "Home"),
];

interface Options {
  readonly text?: string;
  readonly candidates?: readonly WorkspaceDestinationCandidate[];
  readonly thread?: Partial<Record<string, unknown>>;
  readonly support?: WorkspaceRouteSupport;
  readonly enabled?: boolean;
  readonly env?: NodeJS.ProcessEnv;
  readonly provider?: ProviderKind;
  readonly attachments?: readonly ChatAttachment[];
  readonly truncated?: boolean;
}
const unsupported = {
  supported: false,
  reason: "platform-unsupported",
  detail: "none",
} as const satisfies WorkspaceRouteSupport;

function setup(options: Options = {}) {
  const system = makeSystem({ ...callerThread, runtimeMode: "approval-required" });
  const read = system.engine.getReadModel();
  vi.spyOn(system.engine, "getReadModel").mockImplementation(
    () =>
      read.pipe(
        Effect.map((model) => ({
          ...model,
          projects: [
            ...model.projects,
            { id: otherProjectId, title: "Atlas", deletedAt: null, deletingAt: null },
          ],
        })),
      ) as never,
  );
  vi.spyOn(system.repository, "reserve").mockImplementation((input) =>
    Effect.succeed({ ...system.delegation, ...input, state: "reserved" as const }),
  );
  const history = [
    messageEvent({
      threadId: callerThreadId,
      sequence: 1,
      text: options.text ?? "Fix the editor in Target",
      messageId,
      commandId: "client-submit-1",
    }),
    turnStartEvent({
      threadId: callerThreadId,
      sequence: 2,
      messageId,
      commandId: "client-submit-1",
    }),
  ];
  const search = vi.fn((_query: string) =>
    Effect.succeed({
      status: "candidates" as const,
      candidates: [...(options.candidates ?? defaultCandidates)],
      truncated: options.truncated ?? false,
    }),
  );
  const support = vi.fn(() => options.support ?? unsupported);
  const fallback = makeWorkspaceFallback({
    engine: system.engine,
    delegations: system.repository,
    watches: system.projectionThreadWatchRepository,
    events: { readThreadRecentUserTurnEvents: () => Effect.succeed(history) },
    resolver: { search } as never,
    settings: {
      getSettings: Effect.succeed({
        ...DEFAULT_SERVER_SETTINGS,
        workspaceFallbackThreads: options.enabled ?? true,
      }),
    },
    env: options.env ?? {},
    support,
  });
  const thread = {
    ...callerThread,
    runtimeMode: "approval-required",
    parentThread: null,
    archivedAt: null,
    pendingTurnStart: { messageId, requestedSequence: 2 },
    ...options.thread,
  } as unknown as OrchestrationThread;
  const run = () =>
    Effect.runPromise(
      fallback.run({
        thread,
        provider: options.provider ?? "codex",
        requestMessageId: messageId,
        attachments: options.attachments,
      }),
    );
  return { system, run, search, support };
}

const creates = (system: ReturnType<typeof makeSystem>) =>
  system.dispatch.mock.calls
    .map(([command]) => command as { type: string; projectId?: string })
    .filter((command) => command.type === "thread.create");

describe("makeWorkspaceFallback", () => {
  it.each([
    ["platform-unsupported", unsupported, "codex"],
    [
      "sandbox-probe-failed",
      { supported: false, reason: "sandbox-probe-failed", detail: "probe" } as const,
      "claudeAgent",
    ],
    ["provider-unqualified", { supported: true } as const, "opencodeV2"],
  ] as const)("starts one watched thread with reason %s", async (reason, support, provider) => {
    const { system, run } = setup({ support, provider: provider as ProviderKind });
    const result = await run();
    expect(result?.reason).toBe(reason);
    expect(result?.started).toHaveLength(1);
    expect(result?.notice).toContain('"Target"');
    expect(creates(system)).toEqual([expect.objectContaining({ projectId: targetProjectId })]);
    expect(system.addActiveWatch).toHaveBeenCalledWith(
      expect.objectContaining({ watcherThreadId: callerThreadId, sourceMessageId: messageId }),
    );
    expect(system.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "thread.activity.append",
        activity: expect.objectContaining({
          kind: "workspace.fallback.started",
          payload: expect.objectContaining({ projectId: targetProjectId, reason }),
        }),
      }),
    );
  });

  it("starts one thread per named project", async () => {
    const { system, run } = setup({
      text: "Fix the editor in Target, then review the tests in Atlas",
    });
    const result = await run();
    expect(result?.started?.map((s) => s.projectTitle)).toEqual(["Target", "Atlas"]);
    expect(creates(system).map((c) => c.projectId)).toEqual([targetProjectId, otherProjectId]);
  });

  it.each<[string, Options]>([
    ["an unknown project", { text: "Fix the editor in Nowhere" }],
    ["the home project", { text: "Fix the editor in Home" }],
    [
      "an ambiguous project",
      { candidates: [candidate(targetProjectId, "Target"), candidate(otherProjectId, "target")] },
    ],
    [
      "an offline project",
      { candidates: [candidate(targetProjectId, "Target", { status: "offline" })] },
    ],
    ["a path", { text: "Fix the editor in ~/code/target" }],
    ["another host", { text: "Fix the editor in Target on build-box" }],
    ["a transfer", { text: "copy a.txt in Target to b.txt in Atlas" }],
    ["an opt-out", { text: "Fix the editor in Target directly" }],
    ["attachments", { attachments: [{ type: "path" } as unknown as ChatAttachment] }],
    [
      "a dropped project",
      { attachments: [{ type: "project", projectId: "target" } as unknown as ChatAttachment] },
    ],
    ["a delegated child", { thread: { parentThread: { threadId: "parent" } } }],
    ["an archived thread", { thread: { archivedAt: "2026-12-20T00:00:00.000Z" } }],
    ["another pending message", { thread: { pendingTurnStart: { messageId: "other" } } }],
    ["a qualified direct route", { support: { supported: true } }],
    [
      "a project only on a saved remote host",
      { candidates: [candidate(targetProjectId, "Target", { executionTargetId: "ssh:devbox" })] },
    ],
    ["a truncated project search", { truncated: true }],
    ["the disabled setting", { enabled: false }],
    ["the access kill switch", { env: { BIGBUD_DISABLE_WORKSPACE_ACCESS: "1" } }],
    [
      "a full-access session on the target's host",
      { thread: { runtimeMode: "full-access", providerRuntimeExecutionTargetId: "local" } },
    ],
  ])("keeps today's behavior for %s", async (_label, options) => {
    const { system, run } = setup(options);
    await expect(run()).resolves.toBeNull();
    expect(system.dispatch).not.toHaveBeenCalled();
  });

  const fiveProjects = (names: readonly string[]) =>
    names.map((name) => candidate(ProjectId.make(`project-${name}`), name));
  const fiveText =
    "fix the editor in Alpha, review the tests in Beta, fix the editor in Gamma, review the tests in Delta, fix the editor in Epsilon";

  it("asks instead of starting more than the limit, after resolving every name", async () => {
    const names = ["Alpha", "Beta", "Gamma", "Delta", "Epsilon"];
    const { system, run, search } = setup({ text: fiveText, candidates: fiveProjects(names) });
    const result = await run();
    expect(result?.notice).toContain("Nothing was started");
    expect(result?.started).toBeUndefined();
    expect(search).toHaveBeenCalledTimes(5);
    expect(system.dispatch).not.toHaveBeenCalled();
  });

  it("keeps today's behavior when a name past the limit is not a project", async () => {
    const { system, run } = setup({
      text: fiveText,
      candidates: fiveProjects(["Alpha", "Beta", "Gamma", "Delta"]),
    });
    await expect(run()).resolves.toBeNull();
    expect(system.dispatch).not.toHaveBeenCalled();
  });

  it("replays an earlier start without creating a second thread", async () => {
    const { system, run } = setup();
    const first = await run();
    const reserved = system.dispatch.mock.calls.length;
    system.setGetByInvocation(() =>
      Effect.succeed(
        Option.some({
          ...system.delegation,
          targetProjectId,
          childThreadId: first?.started?.[0]?.childThreadId as never,
          state: "watch_armed" as const,
        }),
      ),
    );
    const second = await run();
    expect(second?.started?.[0]).toMatchObject({
      childThreadId: first?.started?.[0]?.childThreadId,
      replayed: true,
    });
    expect(creates(system)).toHaveLength(1);
    expect(system.dispatch.mock.calls.length).toBeGreaterThanOrEqual(reserved);
  });

  it("reports a project whose thread could not start", async () => {
    const { system, run } = setup();
    vi.spyOn(system.repository, "reserve").mockImplementation(() =>
      Effect.fail(new Error("disk full") as never),
    );
    const result = await run();
    expect(result?.started).toEqual([]);
    expect(result?.notice).toContain('No thread could be started for "Target"');
  });
});
