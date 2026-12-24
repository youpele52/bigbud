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
import type { PiAdapterShape } from "../../Services/Pi/Adapter.ts";
import {
  PiDestinationRuntime,
  isIsolatedPiCursor,
  registerIsolatedPi,
} from "./Adapter.destination.ts";
import { privatePiTurn, qualifyPi } from "./Adapter.destination.turn.ts";
import { eventBase } from "./Adapter.utils.ts";

interface LogicalSession {
  readonly session: ProviderSession;
  readonly endpoint: string;
  readonly release: () => void;
  readonly turns: { readonly id: TurnId; readonly items: unknown[] }[];
  active?: ReturnType<typeof privatePiTurn>;
  turnId?: TurnId;
}

interface Deps {
  readonly emit: (events: ReadonlyArray<ProviderRuntimeEvent>) => Effect.Effect<void>;
  readonly hasOrdinarySession: (threadId: ThreadId) => boolean;
}

const invalid = (operation: string) =>
  new ProviderAdapterValidationError({
    provider: "pi",
    operation,
    issue:
      "Isolated Pi requires a fresh authorized text turn on its exact approval-required local session. No native fallback.",
  });

// The model ID travels to the loopback endpoint only; never a path or a flag.
const validModel = (model: string) => /^[\w./:@-]{1,256}$/u.test(model);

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

function completionEvents(
  entry: LogicalSession,
  turnId: TurnId,
  outcome: Awaited<ReturnType<typeof privatePiTurn>["done"]>,
) {
  const events: ProviderRuntimeEvent[] = [];
  const message =
    outcome.state === "completed" && outcome.text ? { id: randomUUID(), text: outcome.text } : null;
  if (message) {
    events.push(
      {
        ...stamp(entry, turnId, message.id),
        type: "content.delta",
        payload: { streamKind: "assistant_text", delta: message.text },
      } as ProviderRuntimeEvent,
      {
        ...stamp(entry, turnId, message.id),
        type: "item.completed",
        payload: {
          itemType: "assistant_message",
          status: "completed",
          title: "Assistant message",
          detail: message.text,
        },
      } as ProviderRuntimeEvent,
    );
  }
  entry.turns.push({ id: turnId, items: message ? [message] : [] });
  events.push({
    ...stamp(entry, turnId),
    type: "turn.completed",
    payload: {
      state: outcome.state,
      ...(outcome.state === "failed" ? { errorMessage: "Private Pi interaction failed." } : {}),
    },
  } as ProviderRuntimeEvent);
  return events;
}

/** An isolated logical session never enters the ordinary Pi RPC registry. It
 * cannot be resumed, steered or renewed on the native extension-host route. */
export const withIsolatedPi = Effect.fn("Pi.withIsolation")(function* (
  ordinary: PiAdapterShape,
  deps: Deps,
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

  const startSession: PiAdapterShape["startSession"] = Effect.fn("Pi.privateStart")(
    function* (input) {
      const runtime = yield* PiDestinationRuntime;
      const { threadId, cwd, modelSelection, sessionEpoch } = input;
      if (!runtime && !fenced.has(threadId) && !isIsolatedPiCursor(input.resumeCursor))
        return yield* ordinary.startSession(input);
      if (
        !runtime ||
        runtime.threadId !== threadId ||
        !cwd ||
        sessionEpoch === undefined ||
        (input.provider && input.provider !== "pi") ||
        input.runtimeMode !== "approval-required" ||
        modelSelection?.provider !== "pi" ||
        !validModel(modelSelection.model) ||
        !isLocalExecutionTarget(
          input.providerRuntimeExecutionTargetId ?? input.executionTargetId,
        ) ||
        !isLocalExecutionTarget(input.workspaceExecutionTargetId ?? input.executionTargetId) ||
        (input.resumeCursor != null && !isIsolatedPiCursor(input.resumeCursor)) ||
        sessions.has(threadId) ||
        deps.hasOrdinarySession(threadId)
      )
        return yield* invalid("startSession");
      fenced.add(threadId);
      const failed = (cause: unknown) =>
        new ProviderAdapterProcessError({
          provider: "pi",
          threadId,
          detail: "Pi could not qualify its private runtime.",
          cause,
        });
      const modelId = modelSelection.model;
      yield* Effect.tryPromise({
        try: (signal) => qualifyPi({ project: cwd, endpoint: runtime.endpoint, modelId }, signal),
        catch: failed,
      });
      const now = new Date().toISOString();
      const session: ProviderSession = {
        threadId,
        sessionEpoch,
        provider: "pi",
        status: "ready",
        runtimeMode: "approval-required",
        cwd,
        model: modelId,
        providerRuntimeExecutionTargetId: "local",
        workspaceExecutionTargetId: "local",
        executionTargetId: "local",
        createdAt: now,
        updatedAt: now,
        resumeCursor: { threadId, isolatedPi: true },
      };
      const release = yield* Effect.try({
        try: () =>
          registerIsolatedPi(threadId, {
            epoch: sessionEpoch,
            endpoint: runtime.endpoint,
            idle: () => {
              const current = sessions.get(threadId);
              return current?.session === session && !current.active;
            },
          }),
        catch: failed,
      });
      const entry: LogicalSession = { session, endpoint: runtime.endpoint, turns: [], release };
      sessions.set(threadId, entry);
      yield* deps
        .emit([
          {
            ...stamp(entry),
            type: "session.started",
            payload: { resume: session.resumeCursor },
          } as ProviderRuntimeEvent,
          {
            ...stamp(entry),
            type: "session.state.changed",
            payload: { state: "ready", reason: "session.started" },
          } as ProviderRuntimeEvent,
        ])
        .pipe(Effect.onError(() => stop(entry)));
      return { ...session };
    },
  );

  const sendTurn: PiAdapterShape["sendTurn"] = Effect.fn("Pi.privateSend")(function* (input) {
    const runtime = yield* PiDestinationRuntime;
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
        (input.modelSelection.provider !== "pi" ||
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
    const turn = privatePiTurn(
      { project: entry.session.cwd!, endpoint: entry.endpoint, modelId: entry.session.model! },
      {
        threadId,
        runtime,
        workspace,
        prompt: input.input,
        current: (): boolean => sessions.get(threadId) === entry && entry.active === turn,
      },
    );
    entry.active = turn;
    yield* Effect.tryPromise({
      try: () => turn.started,
      catch: (cause) =>
        new ProviderAdapterRequestError({
          provider: "pi",
          method: "session.prompt",
          failureClass: "unsafe-to-replay",
          detail: "Private Pi prompt not acknowledged.",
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
    const turnId = TurnId.make(randomUUID());
    entry.turnId = turnId;
    const finish = Effect.gen(function* () {
      const outcome = yield* Effect.promise(() => turn.done);
      if (sessions.get(threadId) !== entry || entry.active !== turn) return;
      const events = completionEvents(entry, turnId, outcome);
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
          } as ProviderRuntimeEvent,
        ])
        .pipe(Effect.andThen(finish.pipe(Effect.forkIn(scope)))),
    );
    return { threadId, turnId, resumeCursor: entry.session.resumeCursor };
  });

  const refuseIsolated = (id: ThreadId) => sessions.has(id) || fenced.has(id);
  return {
    ...ordinary,
    startSession,
    sendTurn,
    steerTurn: (id, text, turnId) =>
      refuseIsolated(id) || !ordinary.steerTurn
        ? Effect.fail(invalid("steerTurn"))
        : ordinary.steerTurn(id, text, turnId),
    rollbackThread: (id, turns) =>
      refuseIsolated(id)
        ? Effect.fail(invalid("rollbackThread"))
        : ordinary.rollbackThread(id, turns),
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
            } as ProviderRuntimeEvent,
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
      return entry
        ? Effect.succeed({
            threadId: id,
            turns: entry.turns.map(({ id: turnId, items }) => ({ id: turnId, items: [...items] })),
          })
        : ordinary.readThread(id);
    },
  } satisfies PiAdapterShape;
});
