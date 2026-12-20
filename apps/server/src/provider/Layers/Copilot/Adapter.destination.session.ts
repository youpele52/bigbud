import { randomUUID } from "node:crypto";
import {
  EventId,
  TurnId,
  type ThreadId,
  type ProviderSession,
  type ProviderRuntimeEvent,
} from "@bigbud/contracts";
import { Effect } from "effect";
import { isLocalExecutionTarget } from "../../../executionTargets.ts";
import { WorkspaceTurn, type WorkspaceTurnValue } from "../../../workspace-access/WorkspaceTurn.ts";
import {
  ProviderAdapterProcessError,
  ProviderAdapterRequestError,
  ProviderAdapterValidationError,
} from "../../Errors.ts";
import type { CopilotAdapterShape } from "../../Services/Copilot/Adapter.ts";
import { buildThreadSnapshot, eventBase, type MutableTurnSnapshot } from "./Adapter.types.ts";
import type { SessionOpsDeps } from "./Adapter.session.start.ts";
import {
  CopilotDestinationRuntime,
  isIsolatedCopilotCursor,
  registerIsolatedCopilot,
} from "./Adapter.destination.ts";
import { openPrivateCopilot } from "./Adapter.destination.sandbox.ts";
import { privateCopilotTurn } from "./Adapter.destination.turn.ts";

interface LogicalSession {
  readonly session: ProviderSession;
  readonly endpoint: string;
  readonly binary: string;
  readonly release: () => void;
  readonly turns: MutableTurnSnapshot[];
  active?: ReturnType<typeof privateCopilotTurn>;
  turnId?: TurnId;
}

const invalid = (operation: string) =>
  new ProviderAdapterValidationError({
    provider: "copilot",
    operation,
    issue:
      "Isolated Copilot requires a fresh authorized text turn on its exact approval-required local session. No native fallback.",
  });
function stamp(entry: LogicalSession, turnId?: TurnId, itemId?: string) {
  return eventBase({
    eventId: EventId.make(randomUUID()),
    createdAt: new Date().toISOString(),
    threadId: entry.session.threadId,
    sessionEpoch: entry.session.sessionEpoch!,
    ...(turnId ? { turnId } : {}),
    ...(itemId ? { itemId } : {}),
  });
}

/** An isolated logical session never enters the ordinary SDK session registry.
 * In particular it cannot be resumed, steered or renewed on the native route. */
export const withIsolatedCopilot = Effect.fn("Copilot.withIsolation")(function* (
  ordinary: CopilotAdapterShape,
  deps: SessionOpsDeps,
) {
  const scope = yield* Effect.scope;
  const sessions = new Map<ThreadId, LogicalSession>();
  const fenced = new Set<ThreadId>();
  const used = new WeakSet<WorkspaceTurnValue["admission"]>();
  const stop = (entry: LogicalSession) =>
    Effect.promise(async () => {
      sessions.delete(entry.session.threadId);
      entry.release();
      entry.active?.interrupt();
      await entry.active?.done;
    });
  const stopAll = Effect.suspend(() =>
    Effect.forEach([...sessions.values()], stop, { discard: true }),
  );
  yield* Effect.addFinalizer(() => stopAll);

  const startSession: CopilotAdapterShape["startSession"] = Effect.fn("Copilot.privateStart")(
    function* (input) {
      const runtime = yield* CopilotDestinationRuntime;
      const { threadId, cwd, modelSelection, sessionEpoch } = input;
      if (!runtime && !fenced.has(threadId) && !isIsolatedCopilotCursor(input.resumeCursor))
        return yield* ordinary.startSession(input);
      if (
        !runtime ||
        runtime.threadId !== threadId ||
        deps.options?.clientFactory ||
        !cwd ||
        sessionEpoch === undefined ||
        (input.provider && input.provider !== "copilot") ||
        input.runtimeMode !== "approval-required" ||
        modelSelection?.provider !== "copilot" ||
        !isLocalExecutionTarget(
          input.providerRuntimeExecutionTargetId ?? input.executionTargetId,
        ) ||
        !isLocalExecutionTarget(input.workspaceExecutionTargetId ?? input.executionTargetId) ||
        (input.resumeCursor != null && !isIsolatedCopilotCursor(input.resumeCursor)) ||
        sessions.has(threadId) ||
        deps.sessions.has(threadId)
      )
        return yield* invalid("startSession");
      fenced.add(threadId);
      const failed = (cause: unknown) =>
        new ProviderAdapterProcessError({
          provider: "copilot",
          threadId,
          detail: "Copilot could not qualify its private runtime.",
          cause,
        });
      const settings = yield* deps.serverSettings.getSettings.pipe(Effect.mapError(failed));
      const binary = yield* Effect.tryPromise({
        try: async () => {
          const probe = await openPrivateCopilot(
            settings.providers.copilot.binaryPath,
            cwd,
            runtime.endpoint,
          );
          await probe.close();
          return probe.binary;
        },
        catch: failed,
      });
      const now = new Date().toISOString();
      const session: ProviderSession = {
        threadId,
        sessionEpoch,
        provider: "copilot",
        status: "ready",
        runtimeMode: "approval-required",
        cwd,
        model: modelSelection.model,
        providerRuntimeExecutionTargetId: "local",
        workspaceExecutionTargetId: "local",
        executionTargetId: "local",
        createdAt: now,
        updatedAt: now,
        resumeCursor: { threadId, isolatedCopilot: true },
      };
      const release = yield* Effect.try({
        try: () =>
          registerIsolatedCopilot(session, runtime.endpoint, () => {
            const current = sessions.get(threadId);
            return current?.session === session && !current.active;
          }),
        catch: failed,
      });
      const entry: LogicalSession = {
        session,
        endpoint: runtime.endpoint,
        binary,
        turns: [],
        release,
      };
      sessions.set(threadId, entry);
      yield* deps
        .emit([
          { ...stamp(entry), type: "session.started", payload: { resume: session.resumeCursor } },
          {
            ...stamp(entry),
            type: "session.state.changed",
            payload: { state: "ready", reason: "session.started" },
          },
        ])
        .pipe(Effect.onError(() => stop(entry)));
      return { ...session };
    },
  );

  const sendTurn: CopilotAdapterShape["sendTurn"] = Effect.fn("Copilot.privateSend")(
    function* (input) {
      const runtime = yield* CopilotDestinationRuntime;
      const workspace = yield* WorkspaceTurn;
      const { threadId, sessionEpoch } = input;
      const entry = sessions.get(threadId);
      if (!entry && !runtime && !workspace && !fenced.has(threadId))
        return yield* ordinary.sendTurn(input);
      const token = workspace?.admission;
      if (
        !entry ||
        !runtime ||
        runtime.threadId !== threadId ||
        runtime.endpoint !== entry.endpoint ||
        entry.active ||
        sessionEpoch !== entry.session.sessionEpoch ||
        input.attachments?.length ||
        input.interactionMode === "plan" ||
        !input.input?.trim() ||
        (input.modelSelection &&
          (input.modelSelection.provider !== "copilot" ||
            input.modelSelection.model !== entry.session.model)) ||
        (token &&
          (token.signal.aborted ||
            token.native ||
            used.has(token) ||
            token.threadId !== threadId ||
            token.sessionEpoch !== sessionEpoch))
      )
        return yield* invalid("sendTurn");
      if (token) used.add(token);
      const turn = privateCopilotTurn({
        threadId,
        runtime,
        workspace,
        binary: entry.binary,
        cwd: entry.session.cwd!,
        model: entry.session.model!,
        prompt: input.input,
        current: (): boolean => sessions.get(threadId) === entry && entry.active === turn,
      });
      entry.active = turn;
      const ack = yield* Effect.tryPromise({
        try: () => turn.started,
        catch: (cause) =>
          new ProviderAdapterRequestError({
            provider: "copilot",
            method: "session.send",
            failureClass: "unsafe-to-replay",
            detail: "Private Copilot send not acknowledged.",
            cause,
          }),
      }).pipe(
        Effect.onError(() =>
          Effect.sync(() => {
            turn.interrupt();
            if (entry.active === turn) delete entry.active;
          }),
        ),
      );
      const turnId = TurnId.make(ack);
      entry.turnId = turnId;
      const finish = Effect.gen(function* () {
        const outcome = yield* Effect.promise(() => turn.done);
        if (sessions.get(threadId) !== entry || entry.active !== turn) return;
        const events: ProviderRuntimeEvent[] = [];
        const { message, state } = outcome;
        if (message) {
          events.push({
            ...stamp(entry, turnId, message.id),
            type: "content.delta",
            payload: { streamKind: "assistant_text", delta: message.text },
          });
          events.push({
            ...stamp(entry, turnId, message.id),
            type: "item.completed",
            payload: {
              itemType: "assistant_message",
              status: "completed",
              title: "Assistant message",
              detail: message.text,
            },
          });
        }
        entry.turns.push({ id: turnId, items: message ? [message] : [] });
        events.push({
          ...stamp(entry, turnId),
          type: "turn.completed",
          payload: {
            state,
            ...(state === "failed" ? { errorMessage: "Private Copilot interaction failed." } : {}),
          },
        });
        delete entry.active;
        delete entry.turnId;
        yield* deps.emit(events);
      });
      yield* Effect.uninterruptible(
        deps
          .emit([
            {
              ...stamp(entry, turnId),
              type: "turn.started",
              payload: { model: entry.session.model! },
            },
          ])
          .pipe(Effect.andThen(finish.pipe(Effect.forkIn(scope)))),
      );
      return { threadId, turnId, resumeCursor: entry.session.resumeCursor };
    },
  );

  return {
    ...ordinary,
    startSession,
    sendTurn,
    steerTurn: (id, text, turnId) =>
      sessions.has(id) || fenced.has(id) || !ordinary.steerTurn
        ? Effect.fail(invalid("steerTurn"))
        : ordinary.steerTurn(id, text, turnId),
    interruptTurn: (id, turnId) => {
      const entry = sessions.get(id);
      if (!entry) return ordinary.interruptTurn(id, turnId);
      return Effect.sync(() => {
        if (!turnId || entry.turnId === turnId) entry.active?.interrupt();
      });
    },
    stopSession: (id) => {
      const entry = sessions.get(id);
      if (!entry) return ordinary.stopSession(id);
      return stop(entry).pipe(
        Effect.andThen(
          deps.emit([
            {
              ...stamp(entry),
              type: "session.exited",
              payload: { reason: "Session stopped", exitKind: "graceful" },
            },
          ]),
        ),
      );
    },
    stopAll: () => stopAll.pipe(Effect.andThen(ordinary.stopAll())),
    listSessions: () =>
      ordinary.listSessions().pipe(
        Effect.map((native) => [
          ...native,
          ...Array.from(sessions.values(), (entry) => ({
            ...entry.session,
            ...(entry.turnId ? { status: "running" as const, activeTurnId: entry.turnId } : {}),
          })),
        ]),
      ),
    hasSession: (id) => (sessions.has(id) ? Effect.succeed(true) : ordinary.hasSession(id)),
    readThread: (id) => {
      const entry = sessions.get(id);
      return entry ? Effect.succeed(buildThreadSnapshot(id, entry.turns)) : ordinary.readThread(id);
    },
  } satisfies CopilotAdapterShape;
});
