import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { MessageId } from "@bigbud/contracts";
import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GitCoreShape } from "../../git/Services/GitCore.ts";
import { sendTurnForThread } from "./ProviderCommandReactorSessionOps.ts";
import {
  createdAt,
  makeSettingsHarness,
  threadId,
} from "./ProviderCommandReactorSessionOps.settings.test.helpers.ts";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("sending after removal of a linked checkout", () => {
  it("keeps the existing chat, sends once from main, and does not repeat hidden workspace context", async () => {
    const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), "bigbud-removed-worktree-send-"));
    roots.push(temporaryRoot);
    const projectRoot = path.join(temporaryRoot, "repo");
    const linkedPath = path.join(temporaryRoot, "feature");
    await mkdir(projectRoot, { recursive: true });
    await mkdir(linkedPath, { recursive: true });
    const canonicalRoot = await realpath(projectRoot);
    const canonicalLinkedPath = await realpath(linkedPath);
    const inventory = [
      `worktree ${canonicalRoot}\0HEAD abc\0branch refs/heads/main`,
      `worktree ${canonicalLinkedPath}\0HEAD def\0branch refs/heads/feature`,
    ].join("\0\0");
    const git = {
      execute: vi.fn(({ args }: { args: string[] }) =>
        Effect.succeed({
          code: 0,
          stdout: args[0] === "rev-parse" ? `${canonicalRoot}/.git\n` : `${inventory}\0\0`,
          stderr: "",
          stdoutTruncated: false,
        }),
      ),
      isInsideWorkTree: vi.fn(() => Effect.succeed(true)),
    } as unknown as GitCoreShape;

    const harness = makeSettingsHarness();
    const mutableServices = harness.services as unknown as {
      git: GitCoreShape;
      lastDispatchedWorkspace: {
        get: (id: typeof threadId) => Effect.Effect<unknown>;
        record: (input: { threadId: typeof threadId; workspace: unknown }) => Effect.Effect<void>;
      };
      orchestrationEngine: { getReadModel: () => Effect.Effect<unknown> };
      providerService: {
        startSession: (
          provider: string,
          input: { cwd?: string },
        ) => Effect.Effect<{ threadId: typeof threadId; cwd?: string }>;
        startSessionFresh: (
          provider: string,
          input: { cwd?: string },
        ) => Effect.Effect<{ threadId: typeof threadId; cwd?: string }>;
      };
    };
    mutableServices.git = git;
    let lastWorkspace: unknown = null;
    mutableServices.lastDispatchedWorkspace = {
      get: () => Effect.succeed(lastWorkspace),
      record: ({ workspace }) =>
        Effect.sync(() => {
          lastWorkspace = workspace;
        }),
    };
    mutableServices.orchestrationEngine.getReadModel = () =>
      Effect.succeed({
        threads: [harness.thread],
        projects: [
          {
            id: harness.thread.projectId,
            workspaceRoot: canonicalRoot,
            workspaceExecutionTargetId: "local",
            deletedAt: null,
          },
        ],
      });
    harness.updateThread({
      worktreePath: canonicalLinkedPath,
      workspaceExecutionTargetId: "local",
      executionTargetId: "local",
    });
    const withWorkingDirectory =
      (start: typeof mutableServices.providerService.startSession) =>
      (provider: string, input: { cwd?: string }) =>
        Effect.map(start(provider, input), (session) => {
          const started = { ...session, cwd: input.cwd ?? canonicalRoot };
          harness.setActiveSession(started as never);
          return started;
        });
    mutableServices.providerService.startSession = withWorkingDirectory(
      mutableServices.providerService.startSession,
    );
    mutableServices.providerService.startSessionFresh = withWorkingDirectory(
      mutableServices.providerService.startSessionFresh,
    );

    await rm(linkedPath, { recursive: true, force: true });
    const input = {
      threadId,
      createdAt,
      messageText: "hi",
      requestMessageId: MessageId.makeUnsafe("removed-worktree-first-send"),
      modelSelection: { provider: "codex" as const, model: "default-model" },
      runtimeMode: "full-access" as const,
      interactionMode: "default" as const,
    };
    await Effect.runPromise(sendTurnForThread(harness.services)(input));

    expect(harness.sendTurn).toHaveBeenCalledTimes(1);
    expect(harness.sendTurn.mock.calls[0]?.[0].input).toContain("hi");
    expect(harness.sendTurn.mock.calls[0]?.[0].input).toContain(
      "the user selected a different workspace for this turn",
    );
    expect(harness.sendTurn.mock.calls[0]?.[0]).not.toHaveProperty("systemMessage");
    expect(harness.thread.messages).toHaveLength(0);
    expect(harness.activeSession?.cwd).toBe(canonicalRoot);

    harness.settle();
    await Effect.runPromise(
      sendTurnForThread(harness.services)({
        ...input,
        messageText: "next",
        requestMessageId: MessageId.makeUnsafe("removed-worktree-second-send"),
      }),
    );
    expect(harness.sendTurn).toHaveBeenCalledTimes(2);
    expect(harness.sendTurn.mock.calls[1]?.[0].input).toContain("next");
    expect(harness.sendTurn.mock.calls[1]?.[0].input).not.toContain(
      "the user selected a different workspace for this turn",
    );
  });
});
