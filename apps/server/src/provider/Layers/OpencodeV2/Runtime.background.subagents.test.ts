import { describe, expect, it } from "vitest";
import { projectV2TurnInterval } from "./Runtime.background.projection.ts";
import { projectV2ProviderInitiatedTurns } from "./Runtime.providerTurns.projection.ts";
import { v2PendingSubagents, v2SubagentReport } from "./Runtime.subagents.ledger.ts";
import {
  nativeIdle,
  nativeLaunch,
  nativeReply,
  nativeReport,
  nativeUser,
  reportAfterIdle,
  reportWhileBusy,
} from "./Runtime.subagents.native.fixture.ts";

describe("user turn projection with native subagents", () => {
  it("keeps a report that arrives while the parent is busy inside the user turn", () => {
    const result = projectV2TurnInterval(reportWhileBusy());
    expect(result?.idle?.id).toBe("msg_idle");
    expect(result?.end).toBe(4);
    expect(result?.assistants.map((message) => message.id)).toEqual([
      "msg_launch",
      "msg_working",
      "msg_after_report",
    ]);
    expect(result?.subagents).toBeUndefined();
  });

  it("ends the user turn at its own idle while the child still runs", () => {
    const { turn, wake } = reportAfterIdle();
    const result = projectV2TurnInterval([...turn, ...wake]);
    expect(result).toMatchObject({ idle: { id: "msg_turn_idle" }, end: 1 });
    expect([...(result?.subagents ?? [])]).toEqual(["ses_childLate"]);
    expect(result?.assistants.map((message) => message.id)).toEqual(["msg_launch_late"]);
  });

  it("accepts a report for a child launched by an earlier turn", () => {
    const earlier = new Set(["ses_earlier"]);
    const interval = [
      nativeReply("msg_busy"),
      nativeReport("msg_r", "ses_earlier"),
      nativeIdle("i"),
    ];
    expect(projectV2TurnInterval(interval, undefined, undefined, earlier)?.idle?.id).toBe("i");
    expect(earlier.has("ses_earlier")).toBe(true); // The caller's ledger is never mutated.
  });

  it.each([
    ["unknown child", nativeReport("msg_r", "ses_unknown")],
    [
      "malformed report",
      { ...nativeReport("msg_r", "ses_childBusy"), metadata: { source: "subagent" } },
    ],
  ] as const)("fails closed on a %s during the busy period", (_name, report) => {
    expect(
      projectV2TurnInterval([nativeLaunch("l", "ses_childBusy"), report, nativeIdle("i")]),
    ).toBeUndefined();
  });

  it("does not track a completed call that claims no running child", () => {
    const launch = nativeLaunch("l", "ses_sync");
    const tool = launch.content[1]!;
    if (tool.type === "tool" && tool.state.status === "completed")
      tool.state.metadata = { sessionID: "ses_sync" };
    const result = projectV2TurnInterval([launch, nativeIdle("i")]);
    expect(result?.idle?.id).toBe("i");
    expect(result?.subagents).toBeUndefined();
  });
});

describe("provider-initiated turn projection", () => {
  it("projects the parent's own reply after a report as one turn", () => {
    const { wake } = reportAfterIdle();
    const projected = projectV2ProviderInitiatedTurns(wake, new Set(["ses_childLate"]));
    expect(projected?.subagents.size).toBe(0);
    expect(projected?.turns).toHaveLength(1);
    expect(projected?.turns[0]).toMatchObject({
      id: "msg_wake_report",
      reports: ["msg_wake_report"],
      idle: { id: "msg_own_idle" },
    });
    expect(projected?.turns[0]?.assistants.map((message) => message.id)).toEqual(["msg_own_reply"]);
  });

  it("separates parallel children reporting in separate busy periods", () => {
    const projected = projectV2ProviderInitiatedTurns(
      [
        nativeReport("r1", "ses_a"),
        nativeReply("a1"),
        nativeIdle("i1"),
        nativeReport("r2", "ses_b"),
        nativeReport("r3", "ses_c"),
        nativeReply("a2"),
        nativeIdle("i2"),
      ],
      new Set(["ses_a", "ses_b", "ses_c"]),
    );
    expect(projected?.turns.map((turn) => [turn.id, turn.reports])).toEqual([
      ["r1", ["r1"]],
      ["r2", ["r2", "r3"]],
    ]);
  });

  it("tracks a child launched or continued inside the parent's own reply", () => {
    const projected = projectV2ProviderInitiatedTurns(
      [
        nativeReport("r1", "ses_a"),
        nativeLaunch("l2", "ses_b", "implementer"),
        nativeLaunch("l3", "ses_a", "reviewer", { continued: true }),
        nativeIdle("i1"),
        nativeReport("r2", "ses_b", "implementer"),
      ],
      new Set(["ses_a"]),
    );
    expect(projected?.turns.map((turn) => turn.id)).toEqual(["r1", "r2"]);
    expect(projected?.turns[1]?.idle).toBeUndefined();
    expect([...(projected?.subagents ?? [])]).toEqual(["ses_a"]);
  });

  it("treats a non-completed report state as terminal for the child, not unknown", () => {
    expect(v2SubagentReport(nativeReport("r", "ses_a", "x", "error"))).toEqual({
      childId: "ses_a",
      completed: false,
    });
    const projected = projectV2ProviderInitiatedTurns(
      [nativeReport("r", "ses_a", "x", "cancelled"), nativeReply("a"), nativeIdle("i")],
      new Set(["ses_a"]),
    );
    expect(projected?.turns[0]?.idle?.id).toBe("i");
  });

  it.each([
    ["an unknown child", [nativeReport("r", "ses_unknown")]],
    ["output with no report", [nativeReply("a"), nativeIdle("i")]],
    ["a shell notice", [{ ...nativeReport("r", "ses_a"), metadata: { source: "shell" } }]],
  ] as const)("fails closed on %s", (_name, messages) => {
    expect(projectV2ProviderInitiatedTurns(messages, new Set(["ses_a"]))).toBeUndefined();
  });

  it("marks a reply the user's next message supersedes before its idle", () => {
    const projected = projectV2ProviderInitiatedTurns(
      [nativeReport("r", "ses_a"), nativeReply("a"), nativeUser("u"), nativeReply("after-user")],
      new Set(["ses_a"]),
    );
    expect(projected?.turns[0]?.idle).toBeUndefined();
    expect(projected?.turns).toEqual([expect.objectContaining({ id: "r", superseded: true })]);
  });
});

it("rebuilds the pending ledger from history, including a continued child that reports once", () => {
  const history = [
    nativeLaunch("l1", "ses_cc", "code-consistency"),
    nativeIdle("i1"),
    nativeUser("u2"),
    nativeLaunch("l2", "ses_cc", "code-consistency", { continued: true }),
    nativeIdle("i2"),
  ];
  expect([...v2PendingSubagents(history)]).toEqual(["ses_cc"]);
  expect(v2PendingSubagents([...history, nativeReport("r", "ses_cc")]).size).toBe(0);
});
