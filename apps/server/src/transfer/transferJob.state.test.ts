import { describe, expect, it } from "vitest";

import { reduceTransferJob, type TransferJobTransition } from "./transferJob.state.ts";

const state = (name: TransferJobTransition["state"]): TransferJobTransition => ({ state: name });

const apply = (
  initial: TransferJobTransition["state"],
  event: Parameters<typeof reduceTransferJob>[1],
) => reduceTransferJob(state(initial), event);

describe("transfer job lifecycle", () => {
  it("walks the successful upload path and preserves warning outcomes", () => {
    const queued = state("queued");
    const scanning = reduceTransferJob(queued, { type: "lanesOpened" });
    const running = reduceTransferJob(scanning, { type: "manifestComplete" });
    const finalizing = reduceTransferJob(running, { type: "entriesSettled", hasWarnings: true });
    expect(
      reduceTransferJob(finalizing, { type: "commitAcknowledged", hasWarnings: true }),
    ).toEqual(state("doneWithWarnings"));
  });

  it("retries a queued lane without changing state", () => {
    expect(apply("queued", { type: "laneUnavailable", reason: "quota" })).toEqual({
      state: "queued",
      reason: "quota",
    });
  });

  it("supports pause and reconnect resume before work completes", () => {
    expect(apply("queued", { type: "pause", reason: "user" })).toEqual({
      state: "paused",
      reason: "user",
    });
    expect(apply("running", { type: "pause", reason: "reconnecting" })).toEqual({
      state: "paused",
      reason: "reconnecting",
    });
    expect(apply("paused", { type: "resume" })).toEqual({
      state: "queued",
      reason: "resume",
    });
  });

  it("recovers unknown commits through status", () => {
    const unknown = apply("finalizing", { type: "commitOutcomeUnknown" });
    expect(reduceTransferJob(unknown, { type: "statusCommitted", hasWarnings: false })).toEqual(
      state("done"),
    );
    expect(reduceTransferJob(unknown, { type: "statusUncommitted" })).toEqual(state("finalizing"));
    expect(reduceTransferJob(unknown, { type: "statusUnknown" })).toEqual({
      state: "failed",
      reason: "TRANSFER_UNKNOWN",
    });
  });

  it("cancels every non-terminal state and expires only queued or paused jobs", () => {
    const cancellable = [
      "queued",
      "scanning",
      "running",
      "paused",
      "finalizing",
      "outcomeUnknown",
    ] as const;
    for (const current of cancellable) {
      expect(apply(current, { type: "cancel" })).toEqual(state("cancelling"));
    }
    expect(apply("cancelling", { type: "cancelAcknowledged" })).toEqual(state("cancelled"));
    expect(apply("queued", { type: "expired" })).toEqual(state("expired"));
    expect(apply("paused", { type: "expired" })).toEqual(state("expired"));
    expect(apply("running", { type: "expired" })).toEqual(state("running"));
    expect(apply("outcomeUnknown", { type: "expired" })).toMatchObject({
      state: "failed",
      reason: expect.stringContaining("Check the destination"),
    });
  });

  it("keeps terminal states and ignores invalid transitions", () => {
    expect(apply("done", { type: "failed", reason: "late error" })).toEqual(state("done"));
    expect(apply("scanning", { type: "commitAcknowledged", hasWarnings: false })).toEqual(
      state("scanning"),
    );
  });
});
