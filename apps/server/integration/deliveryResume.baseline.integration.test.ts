import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { afterEach, describe, expect, it } from "vitest";

import { DESKTOP_SUPERVISOR_REPLAY_BUDGETS } from "../src/desktop-supervisor/desktopSupervisorConfig.ts";
import {
  assistantChunk,
  directCoordinator,
  isLive,
  isRecovery,
  makeStoreBackedEngine,
  openDeliveryClient,
} from "./deliveryResume.integration.shared.ts";

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

async function setup() {
  const store = await makeStoreBackedEngine();
  const coordinator = directCoordinator();
  cleanups.push(store.dispose, () => coordinator.close());
  return { store, coordinator };
}

describe("delivery resume: bounded baseline", () => {
  it("requests a baseline past the route's replay budget, accepts it, then delivers live", async () => {
    const { store, coordinator } = await setup();
    // The direct route used here; the supervisor route keeps its own, smaller budget.
    const pending = DESKTOP_SUPERVISOR_REPLAY_BUDGETS["direct-unmanaged"].maxEvents + 100;
    for (let index = 0; index < pending + 5; index += 1) {
      await store.append(assistantChunk(index, "x"));
    }
    const cursor = 5;

    const client = openDeliveryClient({
      engine: store.engine,
      coordinator,
      consumerId: "main-window",
      appliedSequence: cursor,
    });
    const recovery = await client.until(isRecovery);
    if (recovery.type !== "recovery") throw new Error("expected a recovery request");
    expect(recovery).toMatchObject({
      reasonCode: "replay_budget_exceeded",
      acknowledgedSequence: cursor,
      targetSequence: store.latestSequence(),
    });

    const accepted = await client.acknowledgeBaseline(recovery, recovery.targetSequence);
    expect(accepted).toEqual({
      accepted: true,
      fenced: false,
      acknowledgedSequence: store.latestSequence(),
    });
    const live = await client.until(isLive);
    // The baseline covered everything replay read, so there is nothing left to catch up on.
    expect(live).not.toHaveProperty("replayThroughSequence");

    const next = await store.commit(assistantChunk(pending + 5, "after baseline", false));
    await client.applyThrough(next.sequence);
    expect(client.events.map((event) => event.sequence)).toEqual([next.sequence]);
    expect(client.recoveries).toHaveLength(1);
    await client.drop();
  });

  it("recovers a compacted gap with a baseline and never bridges it with live events", async () => {
    const { store, coordinator } = await setup();
    for (let index = 0; index < 10; index += 1) {
      await store.append(assistantChunk(index, `${index}`));
    }
    // Sequences 1-8 are compacted behind a verified projection baseline at 8.
    const now = "2026-11-28T00:00:00.000Z";
    await store.runtime.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`
          INSERT INTO projection_baselines (
            sequence, format_version, payload_json, payload_hash,
            verification_status, verification_detail, created_at, verified_at
          ) VALUES (8, 1, '{}', 'proof', 'verified', NULL, ${now}, ${now})
        `;
        yield* sql`
          UPDATE orchestration_retention_state SET compact_through_sequence = 8
          WHERE singleton_id = 1
        `;
        for (;;) {
          const result = yield* store.eventStore.compactVerifiedPrefix!(100);
          if (result.complete) return;
        }
      }),
    );

    const client = openDeliveryClient({
      engine: store.engine,
      coordinator,
      consumerId: "stale-window",
      appliedSequence: 3,
    });
    const recovery = await client.until(isRecovery);
    if (recovery.type !== "recovery") throw new Error("expected a recovery request");
    expect(recovery).toMatchObject({ reasonCode: "replay_unavailable", acknowledgedSequence: 3 });
    expect(client.events).toEqual([]);

    const accepted = await client.acknowledgeBaseline(recovery, recovery.targetSequence);
    expect(accepted).toMatchObject({ accepted: true, fenced: false });
    await client.until(isLive);
    expect(client.applied()).toBe(10);

    const next = await store.commit(assistantChunk(10, "after gap", false));
    await client.applyThrough(next.sequence);
    expect(client.events.at(-1)?.sequence).toBe(11);
    expect(client.events.every((event) => event.sequence > 8)).toBe(true);
    expect(client.recoveries).toHaveLength(1);
    await client.drop();
  });
});
