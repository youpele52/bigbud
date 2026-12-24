import { describe, expect, it } from "vitest";

import { makeActivity } from "../logic/session/session.logic.test.helpers";
import {
  buildPendingRequestNotificationCopy,
  collectHydratedThreads,
  collectNewPendingRequestCandidates,
  collectPendingRequestIds,
  type HydratedRequestScope,
} from "./pendingRequest.logic";
import { makeNotificationThread, now } from "./taskCompletion.test.helpers";

function approval(requestId: string, payload: Record<string, unknown> = {}, createdAt = now) {
  return makeActivity({
    kind: "approval.requested",
    createdAt,
    payload: { requestId, requestKind: "command", ...payload },
  });
}

function question(requestId: string, text = "Which database?") {
  return makeActivity({
    kind: "user-input.requested",
    createdAt: now,
    payload: {
      requestId,
      questions: [{ id: "q1", header: "Database", question: text, options: [] }],
    },
  });
}

const idle = makeNotificationThread();
const withActivities = (...activities: ReturnType<typeof makeActivity>[]) =>
  makeNotificationThread({ activities });
const collect = (
  previous: ReturnType<typeof makeNotificationThread>[],
  next: ReturnType<typeof makeNotificationThread>[],
  hydratedThreads: ReadonlyMap<string, HydratedRequestScope> = new Map(),
) => collectNewPendingRequestCandidates(previous, next, { hydratedThreads });

describe("collectNewPendingRequestCandidates", () => {
  it("detects new approvals and questions", () => {
    expect(collect([idle], [withActivities(approval("a-1"), question("q-1"))])).toEqual([
      {
        threadId: "thread-1",
        threadTitle: "Current task",
        requestId: "a-1",
        kind: "approval",
        summary: "Command approval requested",
        autoApproves: false,
      },
      {
        threadId: "thread-1",
        threadTitle: "Current task",
        requestId: "q-1",
        kind: "question",
        summary: "Which database?",
        autoApproves: false,
      },
    ]);
  });

  it("does not repeat requests that were already pending", () => {
    const request = approval("a-1");
    expect(
      collect([withActivities(request)], [withActivities(request, question("q-1"))]),
    ).toMatchObject([{ requestId: "q-1" }]);
  });

  it("ignores side-chat and archived threads", () => {
    const activities = [approval("a-1")];
    for (const hidden of [{ purpose: "side-chat" as const }, { archivedAt: now }]) {
      const next = makeNotificationThread({ ...hidden, activities });
      expect(collect([idle], [next])).toEqual([]);
    }
  });

  it("ignores requests that appear because their thread was hydrated", () => {
    const hydrated = withActivities(approval("a-1"));
    expect(collect([idle], [hydrated], new Map([[hydrated.id, "all"]]))).toEqual([]);
  });

  it("still detects a live approval released with an older page", () => {
    const next = withActivities(approval("a-1"), question("q-1"));
    expect(collect([idle], [next], new Map([[next.id, "questions"]]))).toMatchObject([
      { requestId: "a-1" },
    ]);
  });

  it("still detects a live request created long before the client's clock", () => {
    const old = approval("a-1", {}, "2020-01-01T00:00:00.000Z");
    expect(collect([idle], [withActivities(old)])).toMatchObject([{ requestId: "a-1" }]);
  });

  it("ignores threads absent from the previous snapshot", () => {
    expect(collect([], [withActivities(approval("a-1"))])).toEqual([]);
  });

  it("flags auto-approving approvals", () => {
    const request = approval("a-1", { autoApproveAfterMs: 5_000 });
    expect(collect([idle], [withActivities(request)])).toMatchObject([{ autoApproves: true }]);
  });
});

describe("collectPendingRequestIds", () => {
  it("returns pending approval and question IDs without resolved ones", () => {
    const resolved = makeActivity({
      kind: "approval.resolved",
      createdAt: "2026-11-11T10:00:01.000Z",
      payload: { requestId: "a-1" },
    });
    const thread = withActivities(approval("a-1"), approval("a-2"), question("q-1"), resolved);
    expect(collectPendingRequestIds([thread])).toEqual(new Set(["a-2", "q-1"]));
  });
});

describe("buildPendingRequestNotificationCopy", () => {
  const copyFor = (request: ReturnType<typeof makeActivity>) =>
    buildPendingRequestNotificationCopy(collect([idle], [withActivities(request)])[0]!);

  it("describes approvals, including learning-skill patches", () => {
    expect(copyFor(approval("a-1"))).toEqual({
      title: "Permission needed",
      body: "Current task · Command approval requested",
    });
    expect(copyFor(approval("learning-skill:1")).body).toBe(
      "Current task · Skill improvement suggested",
    );
  });

  it("uses the first question, trimmed to 140 characters", () => {
    expect(copyFor(question("q-1"))).toEqual({
      title: "Question from the agent",
      body: "Current task · Which database?",
    });
    const long = copyFor(question("q-2", "x".repeat(200))).body;
    expect(long).toBe(`Current task · ${"x".repeat(139)}…`);
  });
});

describe("collectHydratedThreads", () => {
  const loaded = { status: "loaded", nextCursor: null } as const;
  const complete = { status: "complete" } as const;
  const failed = { status: "failed", error: "offline", retry: { kind: "initial" } } as const;

  it("counts first loads from every not-yet-loaded state", () => {
    expect(
      collectHydratedThreads(
        { b: { status: "unloaded" }, c: { status: "loading" }, d: failed },
        { a: complete, b: loaded, c: complete, d: loaded },
      ),
    ).toEqual(
      new Map([
        ["a", "all"],
        ["b", "all"],
        ["c", "all"],
        ["d", "all"],
      ]),
    );
  });

  it("scopes an older-page load to questions", () => {
    const older = { status: "loadingOlder" } as const;
    expect(collectHydratedThreads({ a: older, b: older }, { a: loaded, b: complete })).toEqual(
      new Map([
        ["a", "questions"],
        ["b", "questions"],
      ]),
    );
  });

  it("ignores re-syncs of loaded threads and unfinished loads", () => {
    expect(
      collectHydratedThreads(
        { a: loaded, b: complete, c: complete, d: { status: "unloaded" } },
        { a: complete, b: { ...complete }, c: loaded, d: { status: "loading" } },
      ),
    ).toEqual(new Map());
  });
});
