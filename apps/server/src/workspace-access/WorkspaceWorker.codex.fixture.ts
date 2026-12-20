import { Effect } from "effect";
import { expect, vi } from "vitest";
import { BUILT_IN_CHATS_PROJECT_ID } from "@bigbud/contracts/constants/project.constant.ts";
import { isolatedStart, prepareWorkspaceTurn } from "./WorkspaceTurnRuntime.ts";
import { BIGBUD_ORCHESTRATION_NAMESPACE } from "../orchestration-tools/codexThreadDynamicTools.specs.ts";
import type { CodexAppServerManager } from "../codex/codexAppServerManager.ts";
import { qualifiedCodexSession } from "../codex/codexAppServerManager.isolation.ts";
import {
  CodexDestinationRuntime,
  startIsolatedSession,
  admitWorkspaceTurn,
} from "../provider/Layers/Codex/Adapter.destination.ts";
export const runCodexParent = Effect.fn("runCodexParent")(function* (
  coordinator: NonNullable<Parameters<typeof prepareWorkspaceTurn>[0]>,
  thread: Parameters<typeof prepareWorkspaceTurn>[1],
  manager: CodexAppServerManager,
  cwd: string,
  location: {
    workspaceExecutionTargetId?: string;
    providerRuntimeExecutionTargetId?: string;
    executionTargetId?: string;
  },
  direct: boolean,
  modelSelection: { provider: "codex"; model: string },
) {
  const { id: threadId, projectId: home } = thread;
  const messageId = thread.pendingTurnStart?.messageId;
  const cli = process.env.BIGBUD_CODEX_SANDBOX_BINARY;
  const config = yield* isolatedStart(thread, "codex", "approval-required", coordinator);
  if (!config || "issue" in config) throw new Error("missing Codex runtime");
  const session = yield* Effect.promise(() =>
    startIsolatedSession(
      manager,
      {
        threadId,
        ...location,
        sessionEpoch: 1,
        runtimeMode: "approval-required",
        cwd,
        modelSelection,
      },
      cli!,
      config,
    ),
  );
  const native = qualifiedCodexSession(threadId, 1)!;
  if (home === BUILT_IN_CHATS_PROJECT_ID)
    yield* Effect.promise(async () => {
      await expect(
        native.dynamicToolCallHandler!({
          namespace: BIGBUD_ORCHESTRATION_NAMESPACE,
          tool: "home_read",
          arguments: { path: "editor.ts" },
          requestId: 1,
        }),
      ).rejects.toThrow();
    });
  const prepared = yield* prepareWorkspaceTurn(coordinator, thread, session, 1, messageId).pipe(
    Effect.provideService(CodexDestinationRuntime, config),
  );
  if (direct) {
    if (!prepared?.turn) throw new Error(prepared?.notice ?? "No direct grant");
    const turn = prepared.turn;
    yield* Effect.promise(async () => {
      await manager.sendTurn({
        threadId,
        input: `${prepared.notice}\nfix the editor`,
        ...admitWorkspaceTurn(
          { threadId, sessionEpoch: 1, input: "fix the editor" },
          turn,
          config,
          session,
        ),
      });
      await vi.waitFor(() => expect(turn.admission.signal.aborted).toBe(true), {
        timeout: 10000,
      });
    });
  }
  expect(native.session.cwd).toBe(cwd);
  return prepared;
});
