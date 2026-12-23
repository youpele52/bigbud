import { describe, expect, it } from "vitest";

import { resolveThreadStatusPill } from "./Sidebar.logic.status";

const thread = {
  hasActionableProposedPlan: false,
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  interactionMode: "default" as const,
  latestTurn: null,
  session: null,
};

describe("pending request status pills", () => {
  it("colours a pending approval like a pending question", () => {
    const amber = { colorClass: "text-warning", dotClass: "bg-warning", pulse: false };

    expect(resolveThreadStatusPill({ thread: { ...thread, hasPendingApprovals: true } })).toEqual({
      label: "Pending Approval",
      ...amber,
    });
    expect(resolveThreadStatusPill({ thread: { ...thread, hasPendingUserInput: true } })).toEqual({
      label: "Awaiting Input",
      ...amber,
    });
  });
});
