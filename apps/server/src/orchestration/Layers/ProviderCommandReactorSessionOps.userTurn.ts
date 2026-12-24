import { peerObservationIds } from "../PeerObservation.logic.ts";
import { CommandId, EventId, type MessageId, type ThreadId, type TurnId } from "@bigbud/contracts";
import { Effect } from "effect";
import { USER_TURN_BOUND } from "@bigbud/shared/internalTextGeneration";
import type { SessionOpServices } from "./ProviderCommandReactorSessionOps.types.ts";

/** Bind only an actual submitted user message, never internal generation or a provider tool event. */
export const recordSubmittedUserTurn = (
  services: SessionOpServices,
  input: {
    threadId: ThreadId;
    requestMessageId?: MessageId;
    turnId: TurnId;
    sessionEpoch: number;
    createdAt: string;
    /** The provider was idle again when acceptance was recorded, so the turn already ended. */
    providerIdle: boolean;
  },
) =>
  Effect.gen(function* () {
    if (!input.requestMessageId) return;
    const thread = yield* services.resolveThread(input.threadId);
    if (
      !thread?.messages.some(
        (message) => message.id === input.requestMessageId && message.role === "user",
      )
    )
      return;
    const id = `text-generation-user-turn:${input.threadId}:${input.requestMessageId}:${input.sessionEpoch}:${input.turnId}`;
    yield* services.orchestrationEngine
      .dispatch({
        type: "thread.activity.append",
        threadId: input.threadId,
        commandId: CommandId.make(`server:${id}`),
        createdAt: input.createdAt,
        activity: {
          id: EventId.make(id),
          kind: USER_TURN_BOUND,
          tone: "info",
          summary: "User turn submitted",
          turnId: input.turnId,
          payload: {
            messageId: input.requestMessageId,
            providerIdle: input.providerIdle,
            sessionEpoch: input.sessionEpoch,
          },
          createdAt: input.createdAt,
        },
      })
      .pipe(Effect.ignoreCause({ log: true }));
  });

// Reports from the authenticated peer protocol are already final. Do not send
// these notices to a parent model, or attribute usage to a nonexistent turn.
export const publishPeerObservation = Effect.fn("publishPeerObservation")(function* (
  services: SessionOpServices,
  input: { threadId: ThreadId; requestMessageId?: MessageId },
  text: string,
) {
  const { threadId } = input;
  const thread = yield* services.resolveThread(threadId);
  const pending = thread?.pendingTurnStart;
  if (
    !pending ||
    pending.messageId !== input.requestMessageId ||
    thread.session?.activeTurnId ||
    thread.deletedAt ||
    thread.archivedAt ||
    thread.deletingAt
  )
    return false;
  const ids = peerObservationIds(threadId, pending);
  const createdAt = new Date().toISOString();
  yield* services.orchestrationEngine.dispatch({
    type: "thread.message.assistant.complete",
    ...ids,
    threadId,
    text,
    createdAt,
  });
  const session = thread.session;
  if (session?.status === "starting")
    yield* services.orchestrationEngine.dispatch({
      type: "thread.session.set",
      commandId: CommandId.make(`${ids.commandId}:idle`),
      threadId,
      createdAt,
      session: { ...session, status: "ready", updatedAt: createdAt, lastError: null, reason: null },
      expectedSessionEpoch: session.sessionEpoch ?? 0,
      expectedUnboundSession: { status: "starting", updatedAt: session.updatedAt },
    });
  return true;
});
