import { EventId, type OrchestrationThreadActivity } from "@bigbud/contracts";
import { describe, expect, it } from "vitest";
import { derivePendingApprovals, derivePendingUserInputs } from "../lib/mobileModels";
import { MAX_THREAD_ACTIVITIES } from "./mobileOrchestrationEvents.helpers";
import { applyOrchestrationEventToThread } from "./mobileOrchestrationEvents.logic";
import { makeThread } from "./mobileOrchestrationEvents.test.helpers";

function item(
  sequence: number,
  kind = "tool.progress",
  requestId = "same",
): OrchestrationThreadActivity {
  return {
    id: EventId.make(`activity-${sequence}`),
    sequence,
    kind,
    tone: "info",
    summary: kind,
    turnId: null,
    createdAt: new Date(sequence * 1000).toISOString(),
    payload: kind.includes("tool") ? {} : { requestId, questions: [] },
  };
}

function append(
  activities: readonly OrchestrationThreadActivity[],
  activity: OrchestrationThreadActivity,
) {
  const thread = makeThread({ activities });
  return applyOrchestrationEventToThread(thread, {
    type: "thread.activity-appended",
    sequence: activity.sequence!,
    occurredAt: activity.createdAt,
    commandId: null,
    eventId: activity.id,
    aggregateKind: "thread",
    aggregateId: thread.id,
    causationEventId: null,
    correlationId: null,
    metadata: {},
    payload: { threadId: thread.id, activity },
  })!.activities;
}

const progress = Array.from({ length: MAX_THREAD_ACTIVITIES }, (_, i) => item(i + 10));

describe("mobile activity retention", () => {
  it("keeps actionable rows through work-log churn and retires only the matching family", () => {
    let rows = append(
      [item(1, "approval.requested"), item(2, "user-input.requested"), ...progress],
      item(600),
    );
    expect(rows).toHaveLength(MAX_THREAD_ACTIVITIES);
    expect(derivePendingApprovals(rows)).toHaveLength(1);
    expect(derivePendingUserInputs(rows)).toHaveLength(1);
    rows = append(rows, item(601, "provider.approval.respond.failed"));
    expect(derivePendingApprovals(rows)).toHaveLength(0);
    expect(derivePendingUserInputs(rows)).toHaveLength(1);
    rows = append(rows, item(602, "provider.user-input.respond.failed"));
    expect(derivePendingUserInputs(rows)).toHaveLength(0);
    expect(rows.at(-1)?.sequence).toBe(602);
  });
  it("does not pin closed or duplicate requests and keeps newer repeated IDs", () => {
    const rows = append(
      [
        item(1, "approval.requested"),
        item(2, "approval.resolved"),
        item(3, "approval.requested"),
        item(4, "user-input.requested"),
        item(5, "user-input.resolved"),
        ...progress,
      ],
      item(600),
    );
    expect(rows.filter((row) => row.kind.endsWith("requested")).map((row) => row.sequence)).toEqual(
      [3],
    );
    expect(rows).toHaveLength(MAX_THREAD_ACTIVITIES);
    expect(rows.at(-1)?.sequence).toBe(600);
  });
  it("bounds even an all-request window", () => {
    const rows = append(
      Array.from({ length: MAX_THREAD_ACTIVITIES }, (_, i) =>
        item(i, "approval.requested", String(i)),
      ),
      item(600, "approval.requested", "new"),
    );
    expect(rows).toHaveLength(MAX_THREAD_ACTIVITIES);
    expect(rows.at(-1)?.sequence).toBe(600);
  });
});
