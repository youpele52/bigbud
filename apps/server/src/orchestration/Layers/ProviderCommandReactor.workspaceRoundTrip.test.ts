import { mkdtemp, mkdir, realpath, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  CommandId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  MessageId,
  ThreadId,
  TurnId,
} from "@bigbud/contracts";
import type { NextTurnWorkspace } from "@bigbud/contracts/workspace/nextTurnWorkspace.ts";
import {
  ClientOrchestrationCommand,
  ThreadTurnStartCommand,
} from "@bigbud/contracts/orchestration/orchestration.commands.ts";
import { Effect, Schema } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { GitCoreShape } from "../../git/Services/GitCore.ts";
import { validateNextTurnWorkspaceSubmission } from "../../ws/wsRpcContext.commandDispatch.workspace.ts";
import {
  createHarness,
  registerProviderCommandReactorTestCleanup,
  waitFor,
} from "./ProviderCommandReactor.test.helpers.ts";
import { settleActiveTurn } from "./ProviderCommandReactor.test.settleTurn.ts";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("ProviderCommandReactor verified workspace round trip", () => {
  registerProviderCommandReactorTestCleanup();

  it("routes one thread A → B → B → A with fresh cursors only on workspace changes", async () => {
    const temp = await mkdtemp(path.join(os.tmpdir(), "bigbud-workspace-roundtrip-"));
    roots.push(temp);
    const checkout = path.join(temp, "checkout");
    const feature = path.join(temp, "feature");
    await mkdir(checkout, { recursive: true });
    await mkdir(feature, { recursive: true });
    const canonicalCheckout = await realpath(checkout);
    const canonicalFeature = await realpath(feature);
    const gitOutput = [
      `worktree ${canonicalCheckout}\0HEAD abc\0branch refs/heads/main`,
      `worktree ${canonicalFeature}\0HEAD def\0branch refs/heads/feature`,
    ].join("\0\0");
    const git = {
      execute: vi.fn(({ args }: { readonly args: ReadonlyArray<string> }) =>
        Effect.succeed({
          code: 0,
          stdout: args[0] === "rev-parse" ? `${path.join(temp, ".git")}\n` : `${gitOutput}\0\0`,
          stderr: "",
          stdoutTruncated: false,
        }),
      ),
      isInsideWorkTree: vi.fn(() => Effect.succeed(true)),
    } as unknown as GitCoreShape;
    const harness = await createHarness({
      gitCore: git,
      workspaceRoot: canonicalCheckout,
      threadModelSelection: { provider: "cliProxy", model: "recording-model" },
    });

    const inventory = async (): Promise<NextTurnWorkspace[]> =>
      Promise.all(
        [canonicalCheckout, canonicalFeature].map(async (cwd, index) => {
          const info = await stat(cwd);
          return {
            cwd,
            name: path.basename(cwd),
            branch: index === 0 ? "main" : "feature",
            repository: path.join(temp, ".git"),
            identity: `${info.dev}:${info.ino}`,
            executionTargetId: "local",
          };
        }),
      );
    const [workspaceA, workspaceB] = await inventory();
    if (!workspaceA || !workspaceB) throw new Error("Both worktree fixtures are required");
    const threadId = ThreadId.makeUnsafe("thread-1");
    const dispatch = async (input: {
      readonly text: string;
      readonly workspace?: NextTurnWorkspace;
      readonly index: number;
    }) => {
      const createdAt = new Date(Date.UTC(2026, 11, 8, 12, 0, input.index)).toISOString();
      const command = {
        type: "thread.turn.start" as const,
        commandId: CommandId.makeUnsafe(`workspace-roundtrip-${input.index}`),
        threadId,
        message: {
          messageId: MessageId.makeUnsafe(`workspace-message-${input.index}`),
          role: "user" as const,
          text: input.text,
          attachments: [],
        },
        modelSelection: { provider: "cliProxy" as const, model: "recording-model" },
        runtimeMode: "full-access" as const,
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
        ...(input.workspace ? { nextTurnWorkspace: input.workspace } : {}),
        createdAt,
      };
      const payload = Schema.encodeSync(ClientOrchestrationCommand)(command);
      const received = Schema.decodeUnknownSync(ThreadTurnStartCommand)(
        Schema.decodeUnknownSync(ClientOrchestrationCommand)(JSON.parse(JSON.stringify(payload))),
      );
      expect(received.nextTurnWorkspace).toEqual(input.workspace);
      if (input.workspace) {
        await Effect.runPromise(
          validateNextTurnWorkspaceSubmission({
            command: received,
            engine: harness.engine,
            git,
          }),
        );
      }
      await Effect.runPromise(harness.engine.dispatch(received));
      await waitFor(() => harness.sendTurn.mock.calls.length === input.index + 1);
      await harness.drain();
      const started = await Effect.runPromise(harness.engine.getReadModel());
      const startedThread = started.threads.find((entry) => entry.id === threadId);
      const turnId = startedThread?.latestTurn?.turnId;
      if (turnId) {
        await Effect.runPromise(
          harness.engine.dispatch({
            type: "thread.message.assistant.complete",
            commandId: CommandId.makeUnsafe(`workspace-roundtrip-answer-${input.index}`),
            threadId,
            messageId: MessageId.makeUnsafe(`workspace-answer-${input.index}`),
            text: `recorded answer ${input.index}`,
            turnId: TurnId.makeUnsafe(turnId),
            createdAt,
          }),
        );
      }
      await settleActiveTurn(
        harness.engine,
        `workspace-roundtrip-settle-session-${input.index}`,
        createdAt,
        { providerName: "cliProxy", runtimeMode: "full-access" },
      );
      const current = await Effect.runPromise(harness.engine.getReadModel());
      const latestThread = current.threads.find((entry) => entry.id === threadId);
      if (latestThread?.latestTurn) {
        await Effect.runPromise(
          harness.engine.dispatch({
            type: "thread.turn.settle",
            commandId: CommandId.makeUnsafe(`workspace-roundtrip-settle-turn-${input.index}`),
            threadId,
            turnId: TurnId.makeUnsafe(latestThread.latestTurn.turnId),
            sessionEpoch: latestThread.session?.sessionEpoch ?? 0,
            outcome: "completed",
            completedAt: createdAt,
            createdAt,
          }),
        );
      }
    };

    await dispatch({ text: "check now", index: 0 });
    await dispatch({ text: "another check", workspace: workspaceB, index: 1 });
    await dispatch({ text: "another check", workspace: workspaceB, index: 2 });
    await dispatch({ text: "check now", workspace: workspaceA, index: 3 });
    await harness.drain();

    expect(harness.recordedProviderCwds).toEqual([
      canonicalCheckout,
      canonicalFeature,
      canonicalFeature,
      canonicalCheckout,
    ]);
    expect(harness.startSession).toHaveBeenCalledTimes(3);
    expect(harness.startSession.mock.calls[1]?.[1]).toMatchObject({ cwd: canonicalFeature });
    expect(harness.startSession.mock.calls[1]?.[1]).not.toHaveProperty("resumeCursor");
    expect(harness.startSession.mock.calls[2]?.[1]).toMatchObject({ cwd: canonicalCheckout });
    expect(harness.startSession.mock.calls[2]?.[1]).not.toHaveProperty("resumeCursor");

    const providerInputs = harness.sendTurn.mock.calls.map(([input]) => {
      if (
        !input ||
        typeof input !== "object" ||
        !("input" in input) ||
        typeof input.input !== "string"
      )
        throw new Error("Expected a recorded provider prompt");
      return input.input;
    });
    expect(providerInputs[0]).not.toContain("Trusted bigbud context");
    expect(providerInputs[1]?.match(/Trusted bigbud context/g)).toHaveLength(1);
    expect(providerInputs[2]).not.toContain("Trusted bigbud context");
    expect(providerInputs[3]?.match(/Trusted bigbud context/g)).toHaveLength(1);
    expect(providerInputs[3]).toContain("another check");

    const readModel = await Effect.runPromise(harness.engine.getReadModel());
    const thread = readModel.threads.find((entry) => entry.id === threadId);
    expect(
      thread?.messages.filter((message) => message.role === "user").map(({ text }) => text),
    ).toEqual(["check now", "another check", "another check", "check now"]);
    expect(thread?.messages.filter((message) => message.role === "system")).toHaveLength(0);
  });
});
