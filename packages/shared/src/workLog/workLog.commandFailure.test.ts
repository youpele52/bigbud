import { EventId, type OrchestrationThreadActivity, TurnId } from "@bigbud/contracts";
import { describe, expect, it } from "vitest";

import { deriveWorkLogEntries } from "./workLog";

function command(
  sequence: number,
  itemId: string,
  status?: string,
  kind = "tool.completed",
): OrchestrationThreadActivity {
  return {
    id: EventId.make(`event-${sequence}`),
    sequence,
    kind,
    tone: "tool",
    summary: "Run command",
    turnId: TurnId.make("turn-1"),
    createdAt: "2026-12-22T12:00:00.000Z",
    payload: { itemId, itemType: "command_execution", detail: "make check", status },
  };
}

describe("explicit command failures", () => {
  it("keeps failure on the matching completion across ordering, collapse and serialization", () => {
    const activities = [
      command(4, "b", "completed"),
      command(2, "a", "failed"),
      command(1, "a", "inProgress", "tool.updated"),
      command(3, "b", "failed", "tool.updated"),
    ];
    const serialized: OrchestrationThreadActivity[] = JSON.parse(JSON.stringify(activities));
    for (const input of [activities, serialized]) {
      const entries = deriveWorkLogEntries(input, undefined);
      expect(entries.map(({ id, commandFailed, tone }) => [id, commandFailed, tone])).toEqual([
        ["event-2", true, "tool"],
        ["event-4", undefined, "tool"],
      ]);
    }
  });

  it("does not infer failure from other events, legacy data or detail text", () => {
    const entries = deriveWorkLogEntries(
      [
        command(1, "legacy"),
        command(2, "denied", "declined"),
        command(3, "busy", "inProgress"),
        { ...command(4, "other"), payload: { itemType: "file_change", status: "failed" } },
        { ...command(5, "text"), payload: { itemType: "command_execution", detail: "failed" } },
        command(6, "partial", "failed", "tool.updated"),
      ],
      undefined,
    );
    expect(entries).toHaveLength(6);
    for (const entry of entries) expect(entry).not.toHaveProperty("commandFailed");
  });
});
