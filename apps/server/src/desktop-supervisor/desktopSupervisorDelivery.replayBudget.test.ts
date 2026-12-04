import { describe, expect, it, vi } from "vitest";
import type { OrchestrationEvent } from "@bigbud/contracts/orchestration/orchestration.events.ts";

import { DESKTOP_SUPERVISOR_REPLAY_BUDGETS } from "./desktopSupervisorConfig.ts";
import { DesktopSupervisorDeliveryCoordinator } from "./desktopSupervisorDelivery.ts";
import { inspectCompleteReplay } from "./desktopSupervisorDelivery.session.replay.ts";

function event(sequence: number): OrchestrationEvent {
  return {
    sequence,
    eventId: `event-budget-${sequence}`,
    aggregateKind: "thread",
    aggregateId: "thread-budget",
    occurredAt: "2026-11-28T00:00:00.000Z",
    commandId: null,
    causationEventId: null,
    correlationId: null,
    metadata: {},
    type: "thread.pinned",
    payload: { threadId: "thread-budget" },
  } as OrchestrationEvent;
}

/** Serves `latest` retained events in pages, recording each requested page size. */
function pagedHistory(latest: number) {
  const limits: number[] = [];
  const readReplay = vi.fn(async (fromSequenceExclusive: number, limit = 1_000) => {
    limits.push(limit);
    const last = Math.min(latest, fromSequenceExclusive + limit);
    const events: OrchestrationEvent[] = [];
    for (let sequence = fromSequenceExclusive + 1; sequence <= last; sequence += 1) {
      events.push(event(sequence));
    }
    return {
      requestedFromSequenceExclusive: fromSequenceExclusive,
      retainedFromSequenceExclusive: 0,
      earliestAvailableSequence: 1,
      latestSequence: latest,
      availability: "available" as const,
      complete: last === latest,
      events,
    };
  });
  return { readReplay, limits };
}

describe("desktop delivery replay budget per route", () => {
  it("keeps the supervisor budget and raises the in-process routes", () => {
    expect(DESKTOP_SUPERVISOR_REPLAY_BUDGETS.supervisor).toEqual({
      pageLimit: 1_000,
      maxEvents: 4_000,
    });
    for (const route of ["direct-unmanaged", "fallback-fenced"] as const) {
      expect(DESKTOP_SUPERVISOR_REPLAY_BUDGETS[route].maxEvents).toBeGreaterThan(4_000);
    }
  });

  it("replays a gap the supervisor budget would turn into a baseline on the direct route", async () => {
    const supervisorHistory = pagedHistory(10_000);
    const supervisor = await inspectCompleteReplay({
      acknowledgedSequence: 0,
      readReplay: supervisorHistory.readReplay,
      budget: DESKTOP_SUPERVISOR_REPLAY_BUDGETS.supervisor,
    });
    expect(supervisor.recoveryReason).toBe("replay_budget_exceeded");
    expect(supervisor.inspectedEvents).toBe(5_000);
    expect(new Set(supervisorHistory.limits)).toEqual(new Set([1_000]));

    const directHistory = pagedHistory(10_000);
    const direct = await inspectCompleteReplay({
      acknowledgedSequence: 0,
      readReplay: directHistory.readReplay,
      budget: DESKTOP_SUPERVISOR_REPLAY_BUDGETS["direct-unmanaged"],
    });
    expect(direct.recoveryReason).toBeUndefined();
    expect(direct.replay.events).toHaveLength(10_000);
    expect(new Set(directHistory.limits)).toEqual(new Set([2_000]));
  });

  it("defaults to the supervisor budget when no route budget is given", async () => {
    const history = pagedHistory(4_001);
    const inspection = await inspectCompleteReplay({
      acknowledgedSequence: 0,
      readReplay: history.readReplay,
    });
    expect(inspection.recoveryReason).toBe("replay_budget_exceeded");
    expect(inspection.budget).toBe(DESKTOP_SUPERVISOR_REPLAY_BUDGETS.supervisor);
  });

  it("records the route, reason and budget when the direct route chooses a baseline", async () => {
    const coordinator = new DesktopSupervisorDeliveryCoordinator({
      mode: "direct-unmanaged",
      reasonCode: "standalone",
    });
    const log = vi.fn();
    coordinator.deliveryLog = log;
    const budget = DESKTOP_SUPERVISOR_REPLAY_BUDGETS["direct-unmanaged"];
    const latest = budget.maxEvents + 500;
    const subscription = await coordinator.open({
      consumerId: "consumer-budget",
      appliedSequence: 0,
      readReplay: pagedHistory(latest).readReplay,
    });
    let recovery;
    while (!recovery) {
      const item = await subscription.take();
      if (!item) throw new Error("delivery subscription closed before recovery");
      if (item.type === "recovery") recovery = item;
    }
    expect(recovery).toMatchObject({
      route: "direct-unmanaged",
      reasonCode: "replay_budget_exceeded",
      targetSequence: latest,
    });
    expect(log).toHaveBeenCalledWith(
      "desktop delivery chose a projection baseline",
      expect.objectContaining({
        consumerId: "consumer-budget",
        route: "direct-unmanaged",
        reasonCode: "replay_budget_exceeded",
        recoveryId: recovery.recoveryId,
        acknowledgedSequence: 0,
        targetSequence: latest,
        inspectedEvents: latest,
        replayBudgetEvents: budget.maxEvents,
      }),
    );
    await coordinator.close();
  });
});
