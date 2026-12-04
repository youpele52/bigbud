import type { OrchestrationEvent } from "@bigbud/contracts/orchestration/orchestration.events.ts";
import type { OrchestrationDeliveryRecoveryReason } from "@bigbud/contracts/orchestration/orchestration.delivery.ts";
import type { OrchestrationReplayEventsResult } from "@bigbud/contracts/orchestration/orchestration.rpc.ts";

import {
  DESKTOP_SUPERVISOR_REPLAY_BUDGETS,
  type DesktopSupervisorReplayBudget,
} from "./desktopSupervisorConfig.ts";

export type ReplayInspection = {
  readonly replay: OrchestrationReplayEventsResult;
  readonly recoveryReason?: OrchestrationDeliveryRecoveryReason;
  /** Events read before the inspection finished or gave up. */
  readonly inspectedEvents: number;
  readonly budget: DesktopSupervisorReplayBudget;
};

export async function inspectCompleteReplay(input: {
  readonly acknowledgedSequence: number;
  readonly readReplay: (
    fromSequenceExclusive: number,
    limit?: number,
  ) => Promise<OrchestrationReplayEventsResult>;
  /** Defaults to the supervisor route's budget, the most conservative one. */
  readonly budget?: DesktopSupervisorReplayBudget;
}): Promise<ReplayInspection> {
  const budget = input.budget ?? DESKTOP_SUPERVISOR_REPLAY_BUDGETS.supervisor;
  const events: OrchestrationEvent[] = [];
  let cursor = input.acknowledgedSequence;
  for (;;) {
    const page = await input.readReplay(cursor, budget.pageLimit);
    if (page.availability === "gap") {
      return {
        replay: { ...page, events: [] },
        recoveryReason: "replay_unavailable",
        inspectedEvents: events.length,
        budget,
      };
    }
    if (events.length + page.events.length > budget.maxEvents) {
      return {
        replay: { ...page, complete: false, events: [] },
        recoveryReason: "replay_budget_exceeded",
        inspectedEvents: events.length + page.events.length,
        budget,
      };
    }
    events.push(...page.events);
    if (page.complete)
      return { replay: { ...page, events }, inspectedEvents: events.length, budget };
    const nextCursor = page.events.at(-1)?.sequence;
    if (nextCursor === undefined || nextCursor <= cursor) {
      return {
        replay: { ...page, complete: false, events },
        recoveryReason: "replay_unavailable",
        inspectedEvents: events.length,
        budget,
      };
    }
    cursor = nextCursor;
  }
}
