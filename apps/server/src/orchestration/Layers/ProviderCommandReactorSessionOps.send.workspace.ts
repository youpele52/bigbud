import type { NextTurnWorkspace } from "@bigbud/contracts/workspace/nextTurnWorkspace.ts";
import type { OrchestrationThread, ProviderSession } from "@bigbud/contracts";
import { Effect } from "effect";
import { ProviderValidationError } from "../../provider/Errors.ts";
import { isLiveProviderSessionIdle } from "../../provider/liveProviderSessionIdle.ts";
import {
  resolveDispatchWorkspace,
  sameVerifiedDispatchWorkspace,
} from "./ProviderCommandReactorSessionOps.workspace.ts";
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
    const previous = input.services.lastDispatchedWorkspace
      ? yield* input.services.lastDispatchedWorkspace.get(input.request.threadId)
      : null;
    const priorWorkspace =
      previous ??
      dispatchWorkspace?.fallbackFrom ??
      defaultWorkspace ??
      input.request.nextTurnWorkspace;
    return {
      dispatchWorkspace,
      workspaceChanged:
        dispatchWorkspace !== null &&
        ((priorWorkspace !== null && priorWorkspace !== undefined
          ? dispatchWorkspace.cwd !== priorWorkspace.cwd
          : false) ||
          (input.activeSession?.cwd !== undefined &&
            input.activeSession.cwd !== dispatchWorkspace.cwd)),
      workspaceNotice: nextTurnWorkspaceContext(priorWorkspace, dispatchWorkspace),
    };
  },
);

export const verifyTurnWorkspaceBeforeDispatch = Effect.fn("verifyTurnWorkspaceBeforeDispatch")(
  function* (input: {
    readonly services: SessionOpServices;
    readonly thread: OrchestrationThread;
    readonly selected: NextTurnWorkspace | undefined;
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
