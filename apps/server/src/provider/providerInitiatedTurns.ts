/**
 * Shared builder for turns a provider starts without a user message.
 *
 * Some agents reply on their own after background work (for example a subagent) finishes.
 * That reply must appear once, as its own turn. Each adapter keeps its own turn state and
 * marks such a turn as synthetic; a new user send closes it as `completed` before starting
 * the user's turn. This module owns only the `turn.started` event shape, so every provider
 * reports these turns the same way. It holds no provider state.
 *
 * See `docs/plans/2026-12-23-provider-subagents-plan.md`, Phase 1.1.
 *
 * @module providerInitiatedTurns
 */
import type { EventId, ThreadId, TurnId } from "@bigbud/contracts/core/baseSchemas.ts";
import type { ProviderKind } from "@bigbud/contracts/orchestration/orchestration.provider";
import type { ProviderRuntimeEvent } from "@bigbud/contracts/orchestration/providerRuntime.events.ts";
import type { TurnStartedPayload } from "@bigbud/contracts/orchestration/providerRuntime.payloads.ts";
import type {
  ProviderRefs,
  RuntimeEventRawSource,
} from "@bigbud/contracts/orchestration/providerRuntime.primitives.ts";

export type ProviderInitiatedTurnStartedEvent = Extract<
  ProviderRuntimeEvent,
  { type: "turn.started" }
>;

/** `raw.method` marking a provider-initiated `turn.started`, e.g. `pi/synthetic-turn-start`. */
export function providerInitiatedTurnStartMethod(namespace: string) {
  return `${namespace}/synthetic-turn-start` as const;
}

export interface ProviderInitiatedTurnStartInput {
  readonly provider: ProviderKind;
  readonly eventId: EventId;
  readonly threadId: ThreadId;
  readonly turnId: TurnId;
  readonly createdAt: string;
  /** Raw source of the provider output that opened the turn. */
  readonly rawSource: RuntimeEventRawSource;
  /** Prefix of `raw.method`; defaults to `provider`. Claude keeps its historical `claude`. */
  readonly rawMethodNamespace?: string | undefined;
  readonly sessionEpoch?: number | undefined;
  readonly providerRefs?: ProviderRefs | undefined;
  readonly payload?: TurnStartedPayload | undefined;
}

/** Build the `turn.started` event for a turn the provider started on its own. */
export function makeProviderInitiatedTurnStart(
  input: ProviderInitiatedTurnStartInput,
): ProviderInitiatedTurnStartedEvent {
  return {
    type: "turn.started",
    eventId: input.eventId,
    provider: input.provider,
    createdAt: input.createdAt,
    threadId: input.threadId,
    ...(input.sessionEpoch !== undefined ? { sessionEpoch: input.sessionEpoch } : {}),
    turnId: input.turnId,
    payload: input.payload ?? {},
    ...(input.providerRefs ? { providerRefs: input.providerRefs } : {}),
    raw: {
      source: input.rawSource,
      method: providerInitiatedTurnStartMethod(input.rawMethodNamespace ?? input.provider),
      payload: {},
    },
  };
}
