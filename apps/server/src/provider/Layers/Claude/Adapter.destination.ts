import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import * as Context from "effect/Context";
import { Stream } from "effect";
import type { ProviderSendTurnInput, ThreadId, TurnId } from "@bigbud/contracts";
import type { WorkspaceTurnValue } from "../../../workspace-access/WorkspaceTurn.ts";
import type { ClaudeQueryRuntime, ClaudeSessionContext } from "./Adapter.types.ts";
import type { ClaudeSandbox } from "./Adapter.destination.sandbox.ts";

interface IsolatedRuntime {
  readonly threadId: string;
  /** Trusted loopback Messages API origin, without a path. */
  readonly endpoint: string;
  /** Server-side, single-use binding, not a model argument or client callback. */
  readonly bind: (
    admission: WorkspaceTurnValue["admission"],
    native: { readonly nativeThreadId: string; readonly nativeTurnId: string },
  ) => boolean;
}

export const ClaudeDestinationRuntime = Context.Reference<IsolatedRuntime | null>(
  "@bigbud/server/ClaudeDestinationRuntime",
  { defaultValue: () => null },
);

interface PrivateTurn {
  readonly turnId: TurnId;
  readonly prompt: string;
  readonly message: SDKUserMessage;
  readonly controller: AbortController;
  readonly workspace: WorkspaceTurnValue | null;
  readonly runtime: IsolatedRuntime;
}

interface PrivateSession {
  readonly context: ClaudeSessionContext;
  readonly endpoint: string;
  current: PrivateTurn | undefined;
}
const sessions = new Map<string, PrivateSession>();
const used = new WeakSet<WorkspaceTurnValue["admission"]>();

export function isClaudeDestinationSessionQualified(threadId: string, epoch: number) {
  const entry = sessions.get(threadId);
  return (
    !!entry &&
    entry.context.sessionEpoch === epoch &&
    !entry.context.stopped &&
    entry.context.session.status !== "closed"
  );
}

export function pinClaudeWorkerParent(threadId: string, epoch: number, endpoint: string) {
  const entry = sessions.get(threadId);
  return () =>
    !!entry &&
    sessions.get(threadId) === entry &&
    entry.endpoint === endpoint &&
    !entry.current &&
    isClaudeDestinationSessionQualified(threadId, epoch);
}

export function isIsolatedClaudeCursor(cursor: unknown) {
  return (
    !!cursor &&
    typeof cursor === "object" &&
    "isolatedClaude" in cursor &&
    cursor.isolatedClaude === true
  );
}

function retire(turn: PrivateTurn | undefined) {
  turn?.controller.abort();
  turn?.workspace?.admission.revoke();
}

function current(entry: PrivateSession, turn: PrivateTurn) {
  const { context } = entry;
  return (
    sessions.get(context.session.threadId) === entry &&
    !context.stopped &&
    entry.current === turn &&
    !turn.controller.signal.aborted &&
    context.turnState?.turnId === turn.turnId
  );
}

function bind(entry: PrivateSession, turn: PrivateTurn, nativeThreadId: string) {
  const workspace = turn.workspace;
  const native = { nativeThreadId, nativeTurnId: turn.turnId };
  if (
    !workspace ||
    !current(entry, turn) ||
    workspace.admission.signal.aborted ||
    !turn.runtime.bind(workspace.admission, native) ||
    workspace.admission.native?.nativeThreadId !== native.nativeThreadId ||
    workspace.admission.native.nativeTurnId !== native.nativeTurnId
  ) {
    throw new Error("Unverified private Claude turn.");
  }
  return workspace;
}

/** Called immediately before the existing synchronous prompt queue commit. */
export function armClaudeDestination(
  context: ClaudeSessionContext,
  input: ProviderSendTurnInput,
  turnId: TurnId,
  message: SDKUserMessage,
  runtime: IsolatedRuntime | null,
  workspace: WorkspaceTurnValue | null,
) {
  const entry = sessions.get(input.threadId);
  if (
    !runtime ||
    !entry ||
    entry.context !== context ||
    context.sessionEpoch !== input.sessionEpoch ||
    runtime.threadId !== input.threadId ||
    runtime.endpoint !== entry.endpoint ||
    !input.input?.trim() ||
    (workspace &&
      (workspace.admission.signal.aborted ||
        workspace.admission.native ||
        workspace.admission.threadId !== input.threadId ||
        workspace.admission.sessionEpoch !== input.sessionEpoch ||
        used.has(workspace.admission)))
  ) {
    return false;
  }
  if (workspace) used.add(workspace.admission);
  entry.current = {
    runtime,
    workspace,
    turnId,
    prompt: input.input,
    message,
    controller: new AbortController(),
  };
  return true;
}

const refused = async (): Promise<never> => {
  throw new Error("Unavailable in isolated Claude.");
};

export function privateClaudeSessionQuery(
  threadId: ThreadId,
  sandbox: ClaudeSandbox,
  endpoint: string,
  model: string,
) {
  let entry: PrivateSession | undefined;
  const query: ClaudeQueryRuntime = {
    async *[Symbol.asyncIterator]() {
      if (!entry) throw new Error("Missing isolated Claude session.");
      const registered = entry;
      const prompts = Stream.fromQueue(registered.context.promptQueue).pipe(Stream.toAsyncIterable);
      for await (const item of prompts) {
        if (item.type === "terminate") break;
        const turn = registered.current;
        if (!turn || item.message !== turn.message || !current(registered, turn))
          throw new Error("Stale isolated Claude turn.");
        try {
          const { isolatedClaudeQuery } = await import("./Adapter.destination.query.ts");
          for await (const message of isolatedClaudeQuery({
            sandbox,
            threadId,
            model,
            prompt: turn.prompt,
            signal: turn.controller.signal,
            ...(turn.workspace ? { bind: (id: string) => bind(registered, turn, id) } : {}),
          })) {
            if (!current(registered, turn)) throw new Error("Retired isolated Claude turn.");
            yield message;
          }
        } finally {
          if (registered.current === turn) registered.current = undefined;
          retire(turn);
        }
      }
    },
    close() {
      if (entry && sessions.get(threadId) === entry) sessions.delete(threadId);
      retire(entry?.current);
    },
    interrupt: async () => {
      retire(entry?.current);
      return undefined;
    },
    applyFlagSettings: refused,
    getContextUsage: refused,
    initializationResult: refused,
    mcpServerStatus: refused,
    reconnectMcpServer: refused,
    reinitialize: refused,
    rewindFiles: refused,
    setMaxThinkingTokens: refused,
    setMcpPermissionModeOverride: refused,
    setMcpServers: refused,
    setModel: refused,
    setPermissionMode: refused,
    stopTask: refused,
    toggleMcpServer: refused,
  };
  return {
    query,
    register(context: ClaudeSessionContext) {
      if (sessions.has(threadId)) throw new Error("Isolated Claude session already exists.");
      entry = { context, endpoint, current: undefined };
      sessions.set(threadId, entry);
    },
  };
}
