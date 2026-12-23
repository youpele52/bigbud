import {
  EventId,
  ThreadId,
  type ApprovalRequestId,
  type ProviderRuntimeEvent,
} from "@bigbud/contracts";
import { Effect, Scope } from "effect";
import type * as EffectAcpSchema from "effect-acp/schema";
import { vi } from "vitest";

import type { AcpSessionRuntimeShape } from "../../acp/AcpSessionRuntime.ts";
import { createFakeAcpSessionRuntime } from "../../acp/AcpSessionRuntime.test.helpers.ts";
import { initialAcpTurnState } from "../../acp/AcpTurnSettlement.ts";
import type { PendingApproval, PendingUserInput } from "../../acp/acpPendingRequests.ts";
import { makeAntigravityUpdateStepsTracker } from "../../acp/AntigravityProtocol.plans.ts";
import { PROVIDER, type AntigravitySessionContext } from "./Adapter.helpers.ts";

export const AGY_THREAD = ThreadId.make("thread-antigravity");

/** G5's config options and modes on agy 1.6.1. */
export const AGY_CONFIG_OPTIONS: ReadonlyArray<EffectAcpSchema.SessionConfigOption> = [
  {
    id: "model",
    name: "Model",
    category: "model",
    type: "select",
    currentValue: "gemini-helium",
    options: [
      { value: "gemini-helium", name: "Gemini Helium" },
      { value: "gemini-4-hydrogen", name: "Gemini Hydrogen" },
    ],
  },
  {
    id: "thought_level",
    name: "Thinking",
    category: "thought_level",
    type: "select",
    currentValue: "high",
    options: [
      { value: "low", name: "Low" },
      { value: "high", name: "High" },
    ],
  },
] as never;

export const AGY_MODES = {
  currentModeId: "default",
  availableModes: [
    { id: "default", name: "Default" },
    { id: "accept-edits", name: "Accept edits" },
    { id: "auto", name: "Auto" },
    { id: "plan", name: "Plan" },
  ],
};

export function makeAgyRuntime(
  overrides: Partial<AcpSessionRuntimeShape> = {},
): AcpSessionRuntimeShape {
  return {
    ...createFakeAcpSessionRuntime(),
    getModeState: Effect.succeed(AGY_MODES),
    getConfigOptions: Effect.succeed(AGY_CONFIG_OPTIONS),
    prompt: vi.fn(() => Effect.succeed({ stopReason: "end_turn" } as never)),
    cancel: Effect.void,
    ...overrides,
  };
}

export function recordEvents() {
  const events: Array<ProviderRuntimeEvent> = [];
  return {
    events,
    makeEventStamp: () =>
      Effect.succeed({
        eventId: EventId.make("evt-antigravity"),
        createdAt: "2026-12-21T00:00:00.000Z",
      }),
    offerRuntimeEvent: (event: ProviderRuntimeEvent) => Effect.sync(() => void events.push(event)),
    nowIso: Effect.succeed("2026-12-21T00:00:00.000Z"),
    types: () => events.map((event) => event.type),
  };
}

export function makeAgyContext(
  acp: AcpSessionRuntimeShape,
  overrides: Partial<AntigravitySessionContext> = {},
): AntigravitySessionContext {
  return {
    threadId: AGY_THREAD,
    sessionEpoch: 0,
    session: {
      provider: PROVIDER,
      status: "ready",
      runtimeMode: "approval-required",
      cwd: "/tmp/agy-project",
      threadId: AGY_THREAD,
      resumeCursor: { schemaVersion: 1, sessionId: "native-1" },
      createdAt: "2026-12-21T00:00:00.000Z",
      updatedAt: "2026-12-21T00:00:00.000Z",
    },
    scope: Effect.runSync(Scope.make()),
    acp,
    notificationFiber: undefined,
    pendingApprovals: new Map<ApprovalRequestId, PendingApproval>(),
    pendingUserInputs: new Map<ApprovalRequestId, PendingUserInput>(),
    turns: [],
    profileDirectory: "/tmp/agy-profile",
    nativeSessionId: "native-1",
    updateSteps: makeAntigravityUpdateStepsTracker(),
    lastPlanFingerprint: undefined,
    activeTurnId: undefined,
    ...initialAcpTurnState(),
    awaitingFirstPrompt: false,
    resumedTurnCancelled: false,
    idleUpdateCount: 0,
    stopped: false,
    ...overrides,
  };
}

export function fakeAgyProvider() {
  const signIns = { count: 0 };
  return {
    signIns,
    provider: {
      observeSessionConfigOptions: vi.fn(() => Effect.void),
      reportSignInRequired: Effect.sync(() => void signIns.count++),
    },
  };
}
