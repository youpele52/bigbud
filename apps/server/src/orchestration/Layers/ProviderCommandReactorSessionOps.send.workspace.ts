import type { NextTurnWorkspace } from "@bigbud/contracts/workspace/nextTurnWorkspace.ts";
import type { OrchestrationThread, ProviderSession } from "@bigbud/contracts";
import { Effect } from "effect";
import { ProviderValidationError } from "../../provider/Errors.ts";
import { isLiveProviderSessionIdle } from "../../provider/liveProviderSessionIdle.ts";
import { resolveThreadWorkspaceCwd } from "../../checkpointing/Utils.ts";
import {
  resolveDispatchWorkspace,
  sameVerifiedDispatchWorkspace,
} from "./ProviderCommandReactorSessionOps.workspace.ts";
import { workspaceChangeRefusal } from "./ProviderCommandReactorSessionOps.workspace.ts";
import { nextTurnWorkspaceContext } from "./ProviderCommandReactorSessionOps.workspaceContext.ts";
import type {
  SendTurnForThreadInput,
  SessionOpServices,
} from "./ProviderCommandReactorSessionOps.types.ts";

export const prepareTurnWorkspaceDispatch = Effect.fn("prepareTurnWorkspaceDispatch")(
  function* (input: {
    readonly services: SessionOpServices;
    readonly thread: OrchestrationThread;
    readonly request: SendTurnForThreadInput;
    readonly activeSession: ProviderSession | undefined;
  }) {
    const readModel = yield* input.services.orchestrationEngine.getReadModel();
    const project = readModel.projects.find((entry) => entry.id === input.thread.projectId);
    const dispatchWorkspace = yield* resolveDispatchWorkspace({
      git: input.services.git,
      thread: input.thread,
      project,
      selected: input.request.nextTurnWorkspace,
    });
    if (input.request.nextTurnWorkspace && !dispatchWorkspace) {
      return yield* new ProviderValidationError({
        operation: "ProviderCommandReactor.sendTurnForThread",
        issue: "The selected workspace could not be verified. Refresh and select it again.",
      });
    }
    const defaultWorkspace = input.request.nextTurnWorkspace
      ? yield* resolveDispatchWorkspace({
          git: input.services.git,
          thread: input.thread,
          project,
          selected: undefined,
        })
      : dispatchWorkspace;
    const previousCwd =
      input.activeSession?.cwd ??
      resolveThreadWorkspaceCwd({ thread: input.thread, projects: readModel.projects }) ??
      undefined;
    const priorUserTurns = Math.max(
      0,
      input.thread.messages.filter((message) => message.role === "user").length -
        (input.thread.messages.some((message) => message.id === input.request.requestMessageId)
          ? 1
          : 0),
    );
    const refusal = dispatchWorkspace
      ? workspaceChangeRefusal({
          provider: input.activeSession?.provider ?? input.request.modelSelection!.provider,
          previousCwd,
          nextCwd: dispatchWorkspace.cwd,
          priorUserTurns,
          hasResumeCursor: input.activeSession?.resumeCursor !== undefined,
          hasUnverifiedSessionCwd:
            input.activeSession !== undefined && input.activeSession.cwd === undefined,
        })
      : undefined;
    if (refusal) {
      return yield* new ProviderValidationError({
        operation: "ProviderCommandReactor.sendTurnForThread",
        issue: refusal,
      });
    }
    const previous = input.services.lastDispatchedWorkspace
      ? yield* input.services.lastDispatchedWorkspace.get(input.request.threadId)
      : null;
    return {
      dispatchWorkspace,
      workspaceNotice: nextTurnWorkspaceContext(previous ?? defaultWorkspace, dispatchWorkspace),
    };
  },
);

export const verifyTurnWorkspaceBeforeDispatch = Effect.fn("verifyTurnWorkspaceBeforeDispatch")(
  function* (input: {
    readonly services: SessionOpServices;
    readonly thread: OrchestrationThread;
    readonly selected: NextTurnWorkspace;
    readonly expected: NextTurnWorkspace;
  }) {
    const latestThread = yield* input.services.resolveThread(input.thread.id);
    const readModel = yield* input.services.orchestrationEngine.getReadModel();
    const project = readModel.projects.find((entry) => entry.id === input.thread.projectId);
    const workspace = yield* resolveDispatchWorkspace({
      git: input.services.git,
      thread: latestThread ?? input.thread,
      project,
      selected: input.selected,
    });
    const liveSession = (yield* input.services.providerService.listSessions()).find(
      (session) => session.threadId === input.thread.id,
    );
    if (
      !sameVerifiedDispatchWorkspace(input.expected, workspace) ||
      !liveSession ||
      liveSession.cwd !== input.expected.cwd ||
      (liveSession.workspaceExecutionTargetId ?? liveSession.executionTargetId ?? "local") !==
        input.expected.executionTargetId ||
      !isLiveProviderSessionIdle(liveSession)
    ) {
      return yield* new ProviderValidationError({
        operation: "ProviderCommandReactor.sendTurnForThread",
        issue:
          "The selected worktree or provider session changed before dispatch. The turn was not sent; refresh and retry.",
      });
    }
    return liveSession;
  },
);
