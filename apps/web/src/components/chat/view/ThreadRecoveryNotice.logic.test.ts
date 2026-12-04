import type { MessageId } from "@bigbud/contracts";
import { describe, expect, it } from "vitest";

import type {
  ThreadTurnStartRecoveryStep,
  ThreadTurnStartRequest,
} from "../../../models/types/app.types";
import {
  deriveThreadRecoveryNotice,
  observeTurnStartRequest,
  FRESH_SESSION_NOTICE_VISIBLE_MS,
} from "./ThreadRecoveryNotice.logic";
import type { ServerTurnFailure } from "./ThreadRecoveryNotice.failure";

const T0 = Date.parse("2026-10-15T10:00:00.000Z");
// The request's command clock is an hour ahead of the browser: durations must ignore it.
const SKEWED_REQUESTED_AT = new Date(T0 + 3_600_000).toISOString();
const request = (
  outcome: ThreadTurnStartRequest["outcome"] = "pending",
  recoverySteps: ReadonlyArray<ThreadTurnStartRecoveryStep> = [],
): ThreadTurnStartRequest => ({
  messageId: "user-1" as MessageId,
  requestedAt: SKEWED_REQUESTED_AT,
  outcome,
  settledAt: outcome === "pending" ? null : SKEWED_REQUESTED_AT,
  recoverySteps,
});
const failureOf = (failureClass: string): ServerTurnFailure => ({
  pendingMessageId: "user-1" as MessageId,
  failureEventId: "failure-1",
  failureClass,
});
const derive = (
  req: ThreadTurnStartRequest | null,
  nowOffsetMs: number,
  options: { settledAfterMs?: number; failure?: ServerTurnFailure } = {},
) =>
  deriveThreadRecoveryNotice({
    request: req,
    clock:
      req === null
        ? null
        : {
            requestKey: "user-1",
            observedAtMs: T0,
            settledObservedAtMs:
              options.settledAfterMs === undefined ? null : T0 + options.settledAfterMs,
          },
    failure: options.failure ?? null,
    nowMs: T0 + nowOffsetMs,
  });

describe("deriveThreadRecoveryNotice", () => {
  it("stays hidden without a request or a server-side failure", () => {
    expect(derive(null, 60_000)).toEqual({ notice: null, nextChangeInMs: null });
  });

  it("does not schedule or show a banner for slow starts or in-place recovery", () => {
    const hidden = { notice: null, nextChangeInMs: null };
    expect(derive(request(), 1_000)).toEqual(hidden);
    expect(derive(request(), 6_000)).toEqual(hidden);
    expect(derive(request("pending", [{ step: "revive", outcome: "started" }]), 1_000)).toEqual(
      hidden,
    );
    expect(derive(request("started"), 8_000, { settledAfterMs: 7_000 })).toEqual(hidden);
    expect(
      derive(request("started", [{ step: "revive", outcome: "succeeded" }]), 1_500, {
        settledAfterMs: 1_000,
      }),
    ).toEqual(hidden);
  });

  it("turns amber when recovery fell back to a fresh session with transcript replay", () => {
    const steps = [
      { step: "revive", outcome: "failed" },
      { step: "fresh-replay", outcome: "succeeded" },
    ];
    const started = request("started", steps);
    expect(derive(started, 1_500, { settledAfterMs: 1_000 })).toEqual({
      notice: expect.objectContaining({
        kind: "degraded",
        tone: "warning",
        canContinueInNewThread: false,
      }),
      nextChangeInMs: FRESH_SESSION_NOTICE_VISIBLE_MS - 500,
    });
    expect(
      derive(started, 1_000 + FRESH_SESSION_NOTICE_VISIBLE_MS, { settledAfterMs: 1_000 }),
    ).toEqual({ notice: null, nextChangeInMs: null });
  });

  it("keeps the failure banner and new-thread action after a slow start fails", () => {
    const failed = derive(request("failed"), 600_000, { settledAfterMs: 5_000 });
    expect(failed).toEqual({
      notice: expect.objectContaining({
        kind: "failed",
        tone: "error",
        canContinueInNewThread: true,
      }),
      nextChangeInMs: null,
    });
  });

  it("shows a fork-only failure from server state alone, so it survives a reload", () => {
    for (const failureClass of ["session-dead", "unsafe-to-replay"]) {
      const notice = derive(null, 0, { failure: failureOf(failureClass) }).notice;
      expect(notice).toMatchObject({ kind: "failed", tone: "error", canContinueInNewThread: true });
    }
    expect(derive(null, 0, { failure: failureOf("auth-or-quota") }).notice).toBeNull();
  });

  it("explains an unavailable provider and offers only the manual new-thread action", () => {
    const notice = derive(null, 0, { failure: failureOf("provider-unavailable") }).notice;
    expect(notice).toMatchObject({ kind: "failed", tone: "error", canContinueInNewThread: true });
    expect(notice?.description).toMatch(/not available/i);
  });

  it("does not describe a setup or uncertain-admission refusal as permanent session loss", () => {
    const notice = derive(null, 0, { failure: failureOf("unsafe-to-replay") }).notice;
    expect(notice).toMatchObject({ kind: "failed", tone: "error", canContinueInNewThread: true });
    expect(notice?.description).toContain("resolve the error above before sending again");
    expect(notice?.description).not.toContain("session cannot be resumed");
    expect(derive(null, 0, { failure: failureOf("session-dead") }).notice?.description).toContain(
      "session cannot be resumed",
    );
  });

  it("offers the manual new-thread action for a rejected request such as a retired model", () => {
    const notice = derive(null, 0, { failure: failureOf("invalid-request") }).notice;
    expect(notice).toMatchObject({ kind: "failed", tone: "error", canContinueInNewThread: true });
    expect(notice?.description).toMatch(/model/i);
  });

  it("shows the provider's true reason for a rejected request instead of guessing a retired model", () => {
    const detail =
      "Muse Code is qualified only for auto-accept-edits. Switch this thread's Access mode to Auto-accept edits (composer ··· menu → Access), then send again.";
    const notice = derive(null, 0, {
      failure: { ...failureOf("invalid-request"), detail },
    }).notice;
    expect(notice).toMatchObject({ kind: "failed", tone: "error", canContinueInNewThread: true });
    expect(notice?.description).toBe(detail);
    expect(notice?.description).not.toMatch(/no longer offered/i);
  });

  it("a started retry of the failed message replaces the failure notice", () => {
    const options = { settledAfterMs: 800, failure: failureOf("session-dead") };
    expect(derive(request("started"), 1_000, options).notice).toBeNull();
  });

  it("never shows anything for fast starts or fast in-place failures", () => {
    expect(derive(request("started"), 1_000, { settledAfterMs: 800 }).notice).toBeNull();
    expect(derive(request("failed"), 1_000, { settledAfterMs: 800 }).notice).toBeNull();
  });

  it("never says the session cannot be resumed when the remote target was unavailable", () => {
    const remote: ServerTurnFailure = {
      ...failureOf("session-dead"),
      remoteTarget: { reason: "auth-required", authMode: "password" },
    };
    expect(derive(null, 0, { failure: remote }).notice).toBeNull();
    expect(
      derive(request("failed"), 600_000, { settledAfterMs: 6_000, failure: remote }).notice,
    ).toBeNull();
  });
});

describe("observeTurnStartRequest", () => {
  const pending = request();
  it("keeps the first browser observation and records the settlement once", () => {
    const first = observeTurnStartRequest(undefined, pending, T0);
    expect(first).toEqual({
      requestKey: expect.any(String),
      observedAtMs: T0,
      settledObservedAtMs: null,
    });
    expect(observeTurnStartRequest(first ?? undefined, pending, T0 + 9_000)).toBe(first);
    const settled = observeTurnStartRequest(first ?? undefined, request("started"), T0 + 7_000);
    expect(settled).toMatchObject({ observedAtMs: T0, settledObservedAtMs: T0 + 7_000 });
    expect(observeTurnStartRequest(settled ?? undefined, request("started"), T0 + 9_000)).toBe(
      settled,
    );
  });

  it("restarts for a new request and forgets a cleared one", () => {
    const first = observeTurnStartRequest(undefined, pending, T0) ?? undefined;
    const next = { ...pending, messageId: "user-2" as MessageId };
    expect(observeTurnStartRequest(first, next, T0 + 50)).toMatchObject({ observedAtMs: T0 + 50 });
    expect(observeTurnStartRequest(first, null, T0 + 50)).toBeNull();
  });
});
