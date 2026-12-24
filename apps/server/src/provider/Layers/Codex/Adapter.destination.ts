import {
  authorizeIsolatedHome,
  matchesIsolatedHome,
  type CodexRemoteHome,
} from "../../../codex/codexAppServerManager.isolation.home.ts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { ProviderSessionDirectoryShape } from "../../Services/ProviderSessionDirectory.ts";
import { toStartSessionError } from "./Adapter.session.shared.ts";
import type {
  ProviderSession,
  ProviderSessionStartInput,
  ProviderSendTurnInput,
} from "@bigbud/contracts/orchestration/provider.ts";
import type { CodexAppServerManager } from "../../../codex/codexAppServerManager.ts";
import type { CodexDestinationAdmission } from "../../../codex/codexAppServerManager.destination.ts";
import {
  qualifiedCodexSession,
  readIsolatedHome,
} from "../../../codex/codexAppServerManager.isolation.ts";
import { readBoolean } from "../../../codex/codexAppServerManager.protocol.ts";
import { createCodexThreadOrchestrationDynamicToolHandler } from "../../../orchestration-tools/codexThreadDynamicTools.ts";
import {
  isolatedCodexSpecs,
  type CodexDestinationDispatcher,
} from "../../../orchestration-tools/codexThreadDynamicTools.destination.ts";
import { BIGBUD_ORCHESTRATION_NAMESPACE } from "../../../orchestration-tools/codexThreadDynamicTools.specs.ts";
import type { WorkspaceTurnValue } from "../../../workspace-access/WorkspaceTurn.ts";
import { toCodexManagerModelSelection } from "./Adapter.session.modelSelection.ts";

export interface IsolatedRuntime {
  readonly threadId: string;
  readonly endpoint: string;
  /** Supplied only by the SDK host after revalidating the managed owner. */
  readonly remoteHome?: CodexRemoteHome;
  readonly rootless?: true;
}

/** Host opt-in for this exact thread. Never accepted from provider/tool arguments. */
export const CodexDestinationRuntime = Context.Reference<IsolatedRuntime | null>(
  "@bigbud/server/CodexDestinationRuntime",
  { defaultValue: () => null },
);

const dispatchers = new WeakMap<CodexDestinationAdmission, CodexDestinationDispatcher>();

export function isCodexDestinationSessionQualified(
  threadId: string,
  sessionEpoch: number,
): boolean {
  return qualifiedCodexSession(threadId, sessionEpoch) !== undefined;
}

export function isIsolatedCursor(cursor: unknown) {
  return readBoolean(cursor, "isolatedCodex") === true;
}

/**
 * The directory retains the isolation fence even when a fresh retry omits the
 * cursor. A cursor can require isolation but never authorize it. Recovery needs
 * the host-supplied runtime, an epoch and a local approval-required provider.
 * Private native history dies with the child: always start a new sandbox and
 * thread, then require a new coordinator admission before any destination call.
 */
export function makeIsolatedStart(
  manager: CodexAppServerManager,
  directory: ProviderSessionDirectoryShape,
) {
  const fenced = new Set<string>();
  return Effect.fn("Codex.isolatedStart")(function* (
    input: ProviderSessionStartInput,
    binaryPath: string,
  ) {
    const runtime = yield* CodexDestinationRuntime;
    const { threadId } = input;
    const persisted = Option.getOrUndefined(
      yield* directory
        .getBinding(threadId)
        .pipe(Effect.mapError((cause) => toStartSessionError(threadId, cause))),
    );
    const cursor = persisted?.provider === "codex" ? persisted.resumeCursor : undefined;
    if (
      !runtime &&
      !fenced.has(threadId) &&
      !isIsolatedCursor(input.resumeCursor) &&
      !isIsolatedCursor(cursor)
    )
      return undefined;
    if (runtime && cursor != null && !isIsolatedCursor(cursor)) {
      return yield* toStartSessionError(
        threadId,
        new Error("An existing native Codex session cannot be converted to an isolated session."),
      );
    }
    fenced.add(threadId);
    return yield* Effect.tryPromise({
      try: () => startIsolatedSession(manager, input, binaryPath, runtime),
      catch: (cause) => toStartSessionError(threadId, cause),
    });
  });
}

export async function startIsolatedSession(
  manager: CodexAppServerManager,
  input: ProviderSessionStartInput,
  binaryPath: string,
  runtime: IsolatedRuntime | null,
) {
  const { threadId, sessionEpoch } = input;
  const previous = manager.listSessions().find((session) => session.threadId === threadId);
  if (
    !runtime ||
    runtime.threadId !== threadId ||
    !matchesIsolatedHome(input, runtime.remoteHome) ||
    sessionEpoch === undefined ||
    (input.resumeCursor != null && !isIsolatedCursor(input.resumeCursor)) ||
    (previous &&
      (!isIsolatedCursor(previous.resumeCursor) ||
        previous.activeTurnId ||
        previous.status === "connecting" ||
        previous.status === "running" ||
        sessionEpoch <= (previous.sessionEpoch ?? 0)))
  ) {
    throw new Error(
      "Isolated Codex requires explicit opt-in and a fresh session; no native fallback.",
    );
  }
  if (previous) manager.stopSession(threadId);
  let owner: ReturnType<typeof qualifiedCodexSession>;
  const destination = createCodexThreadOrchestrationDynamicToolHandler(
    threadId,
    undefined,
    async (token, call) => {
      const dispatch = dispatchers.get(token);
      if (!dispatch || !isCodexDestinationSessionQualified(threadId, sessionEpoch))
        throw new Error("No current destination dispatcher.");
      return dispatch(token, call);
    },
  );
  const remoteHome = runtime.remoteHome;
  const allowHomeRead = !remoteHome && !runtime.rootless;
  const session = await manager.startSession(
    authorizeIsolatedHome(
      {
        threadId,
        sessionEpoch,
        runtimeMode: input.runtimeMode,
        ...(input.cwd !== undefined ? { cwd: input.cwd } : {}),
        ...(input.providerRuntimeExecutionTargetId !== undefined
          ? { providerRuntimeExecutionTargetId: input.providerRuntimeExecutionTargetId }
          : {}),
        ...(input.workspaceExecutionTargetId !== undefined
          ? { workspaceExecutionTargetId: input.workspaceExecutionTargetId }
          : {}),
        ...(input.executionTargetId !== undefined
          ? { executionTargetId: input.executionTargetId }
          : {}),
        binaryPath,
        provider: "codex",
        isolatedEndpoint: runtime.endpoint,
        ...toCodexManagerModelSelection(input.modelSelection),
        dynamicTools: isolatedCodexSpecs().filter(
          (spec) => allowHomeRead || spec.name !== "home_read",
        ),
        dynamicToolCallHandler: async (call) => {
          if (!owner || qualifiedCodexSession(threadId, sessionEpoch) !== owner)
            throw new Error("Stale isolated Codex process.");
          if (
            allowHomeRead &&
            call.tool === "home_read" &&
            call.namespace === BIGBUD_ORCHESTRATION_NAMESPACE
          )
            return readIsolatedHome(threadId, sessionEpoch, call.arguments);
          if (
            call.tool !== "destination_metadata" &&
            call.tool !== "destination_read" &&
            call.tool !== "destination_propose" &&
            call.tool !== "destination_check" &&
            call.tool !== "destination_search" &&
            call.tool !== "destination_copy" &&
            call.tool !== "destination_list" &&
            call.tool !== "destination_create"
          )
            throw new Error("Unsupported isolated tool.");
          return destination(call);
        },
        developerInstructions: !allowHomeRead
          ? "Use only destination tools for the exact authorized IDs. No implicit project access, shell, MCP, delegation or fallback is available."
          : "Use home_read for project text files. Only use destination tools for the exact authorized IDs. No shell, MCP, delegation or fallback is available.",
      },
      remoteHome,
    ),
  );
  owner = qualifiedCodexSession(threadId, sessionEpoch, runtime.endpoint);
  if (!owner || !isIsolatedCursor(session.resumeCursor)) {
    manager.stopSession(threadId);
    throw new Error("Isolated Codex did not qualify.");
  }
  return session;
}

export function admitWorkspaceTurn(
  input: ProviderSendTurnInput,
  turn: WorkspaceTurnValue | null,
  runtime: IsolatedRuntime | null = null,
  live?: ProviderSession,
) {
  const active =
    input.sessionEpoch === undefined
      ? undefined
      : qualifiedCodexSession(input.threadId, input.sessionEpoch, runtime?.endpoint);
  if (
    (runtime && (runtime.threadId !== input.threadId || !active)) ||
    (active && !matchesIsolatedHome(active.session, runtime?.remoteHome)) ||
    (live && isIsolatedCursor(live.resumeCursor) && !matchesIsolatedHome(live, runtime?.remoteHome))
  ) {
    throw new Error("An isolated Codex turn cannot fall back to a native session.");
  }
  if (!turn) return {};
  const { admission, dispatch } = turn;
  if (
    input.threadId !== admission.threadId ||
    input.sessionEpoch !== admission.sessionEpoch ||
    admission.signal.aborted ||
    dispatchers.has(admission) ||
    !isCodexDestinationSessionQualified(input.threadId, admission.sessionEpoch)
  ) {
    throw new Error("Destination turn requires the original qualified Codex session.");
  }
  dispatchers.set(admission, dispatch);
  admission.signal.addEventListener("abort", () => dispatchers.delete(admission), { once: true });
  return { destinationAdmission: admission };
}
