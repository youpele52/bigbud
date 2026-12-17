import { EventId } from "@bigbud/contracts/core/baseSchemas";
import { maintenanceResultSummary } from "@bigbud/shared/maintenance.result";
import { it, expect } from "vitest";
import { render } from "vitest-browser-react";
import { MessagesTimeline } from "./MessagesTimeline";
import { createBaseTimelineProps } from "./MessagesTimeline.virtualization.test.fixtures";

it("shows the verified installer action but not private facts or mismatched summaries", async () => {
  const summary = maintenanceResultSummary("verified-resolved", "transaction.retried");
  const activity = {
    id: EventId.makeUnsafe("maintenance-result:1"),
    kind: "maintenance.result",
    tone: "info",
    summary,
    payload: {
      outcome: "verified-resolved",
      actionCode: "transaction.retried",
      receiptIds: ["private-receipt"],
    },
    turnId: null,
    createdAt: "2026-03-17T19:12:28.000Z",
  } as const;
  const props = createBaseTimelineProps({ messages: [] });
  const view = await render(
    <MessagesTimeline
      {...props}
      scrollContainer={null}
      maintenanceActivities={[
        activity,
        {
          ...activity,
          id: EventId.makeUnsafe("maintenance-result:2"),
          summary: "private diagnostic",
        },
        {
          ...activity,
          id: EventId.makeUnsafe("maintenance-result:3"),
          payload: { ...activity.payload, actionCode: "none" },
        },
      ]}
    />,
  );
  expect(document.querySelectorAll('[data-maintenance-result="true"]')).toHaveLength(1);
  expect(document.body.textContent).toContain(summary);
  expect(document.body.textContent).not.toContain("private");
  await view.unmount();
});
