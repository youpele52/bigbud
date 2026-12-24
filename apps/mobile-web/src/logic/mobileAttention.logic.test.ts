import {
  BUILT_IN_CHATS_PROJECT_ID,
  EventId,
  ThreadId,
  type OrchestrationThread,
  type OrchestrationReadModel,
} from "@bigbud/contracts";
import { describe, expect, it } from "vitest";
import type { StoredMobileSession } from "../lib/mobileSession";
import { bindMobileSessionAuthority } from "../lib/mobileSessionAuthority";
import { makeThread } from "./mobileOrchestrationEvents.test.helpers";
import { initialMobileRecoveryState } from "./mobileRecovery.types";
import { attentionEntries, beginAttention, resolveAttention } from "./mobileAttention.logic";

function paired(scope: StoredMobileSession["scope"] = "thread-control", authority = "a") {
  return bindMobileSessionAuthority<StoredMobileSession>(
    {
      sessionId: "same-session",
      sessionToken: "secret-token",
      backendBaseUrl: "https://example.com",
      websocketUrl: "",
      expiresAt: "2099-01-01T00:00:00Z",
      scope,
    },
    authority.repeat(32),
  );
}
const requested = {
  id: EventId.make("request-1"),
  tone: "approval",
  kind: "approval.requested",
  createdAt: "2026-12-22T00:00:00Z",
  summary: "Approval",
  turnId: null,
  payload: { requestId: "private-id", detail: "private-detail" },
} as const;
const thread = makeThread({ activities: [requested] });
function snapshot(
  threads: readonly OrchestrationThread[],
  deletedAt: string | null = null,
): OrchestrationReadModel {
  return {
    snapshotSequence: 1,
    updatedAt: requested.createdAt,
    threads,
    projects: [
      {
        id: thread.projectId,
        title: "Project",
        workspaceRoot: null,
        defaultModelSelection: null,
        scripts: [],
        createdAt: requested.createdAt,
        updatedAt: requested.createdAt,
        deletingAt: null,
        deletedAt,
      },
    ],
  };
}
const project = snapshot([thread]).projects[0]!;
const current = {
  ...initialMobileRecoveryState("current"),
  actionsAvailable: true,
  selectedThreadId: thread.id,
  selectedThreadStatus: "present" as const,
};

describe("mobile attention handoff", () => {
  it("does not rescan unchanged activity history while messages stream, but clears resolved requests", () => {
    const owner = paired();
    let reads = 0;
    const activities = [
      {
        ...requested,
        get kind() {
          reads++;
          return requested.kind;
        },
      },
    ];
    expect(attentionEntries(owner, snapshot([{ ...thread, activities }]))).toHaveLength(1);
    const before = reads;
    expect(before).toBeGreaterThan(0);
    for (let i = 0; i < 30; i++) {
      const entries = attentionEntries(
        owner,
        snapshot([{ ...thread, title: `thread ${i}`, activities }]),
      );
      expect(entries[0]?.title).toBe(`thread ${i}`);
    }
    expect(reads).toBe(before);
    const resolved = { ...requested, id: EventId.make("resolved"), kind: "approval.resolved" };
    expect(
      attentionEntries(owner, snapshot([{ ...thread, activities: [...activities, resolved] }])),
    ).toEqual([]);
  });
  it("excludes hidden chats, deleted projects and retired providers and rechecks the thread on arrival", () => {
    const owner = paired();
    const [target] = attentionEntries(owner, snapshot([thread]));
    const token = beginAttention(owner, target!);
    expect(attentionEntries(owner, snapshot([thread], requested.createdAt))).toEqual([]);
    const side = makeThread({ purpose: "side-chat", activities: [requested] });
    const retired = makeThread({
      modelSelection: { provider: "opencode", model: "legacy" },
      activities: [requested],
    });
    for (const hidden of [side, retired]) {
      expect(attentionEntries(owner, snapshot([hidden]))).toEqual([]);
      expect(resolveAttention(token, owner, hidden.id, hidden, current, project)).toBe(
        "unavailable",
      );
    }
  });
  it("rechecks the selected project after deletion or a move and allows built-in chats without a project row", () => {
    const owner = paired();
    const token = beginAttention(owner, attentionEntries(owner, snapshot([thread]))[0]!);
    expect(resolveAttention(token, owner, thread.id, thread, current, project)).toBe("matched");
    for (const removed of [
      null,
      { ...project, deletedAt: requested.createdAt },
      { ...project, deletingAt: requested.createdAt },
    ]) {
      expect(resolveAttention(token, owner, thread.id, thread, current, removed)).toBe(
        "unavailable",
      );
    }
    const chat = { ...thread, projectId: BUILT_IN_CHATS_PROJECT_ID };
    expect(resolveAttention(token, owner, chat.id, chat, current, null)).toBe("unavailable");
    const selected = beginAttention(
      owner,
      attentionEntries(owner, { ...snapshot([chat]), projects: [] })[0]!,
    );
    expect(resolveAttention(selected, owner, chat.id, chat, current, null)).toBe("matched");
  });
  it("never substitutes another approval, another host, a reused ID or another thread", () => {
    const session = paired();
    const [target] = attentionEntries(session, snapshot([thread]));
    const token = beginAttention(session, target!);
    expect(token).not.toContain("private");
    expect(token).not.toContain("secret-token");
    const resolve = (owner = session, candidate = thread) =>
      resolveAttention(token, owner, candidate.id, candidate, current, project);
    expect(resolve()).toBe("matched");
    expect(resolve(paired("thread-control", "b"))).toBe("unavailable");
    expect(resolve(paired())).toBe("unavailable");
    expect(
      resolve(session, makeThread({ id: ThreadId.make("other"), activities: [requested] })),
    ).toBe("unavailable");
    expect(
      resolve(
        session,
        makeThread({ activities: [{ ...requested, payload: { requestId: "other" } }] }),
      ),
    ).toBe("unavailable");
    expect(
      resolve(
        session,
        makeThread({ activities: [{ ...requested, createdAt: "2026-12-23T00:00:00Z" }] }),
      ),
    ).toBe("unavailable");
    expect(
      resolve(
        session,
        makeThread({ activities: [requested, { ...requested, kind: "approval.resolved" }] }),
      ),
    ).toBe("unavailable");
    expect(
      resolveAttention(
        token,
        session,
        thread.id,
        thread,
        { ...current, freshness: "refreshing" },
        project,
      ),
    ).toBe("checking");
    expect(resolveAttention(undefined, session, thread.id, thread, current, project)).toBe(
      "ordinary",
    );
  });
  it("offers questions only to thread-control and excludes removed threads and unverified callers", () => {
    const question = makeThread({
      activities: [
        {
          ...requested,
          kind: "user-input.requested",
          payload: { requestId: "ask", questions: [{ id: "q" }] },
        },
      ],
    });
    const owner = paired();
    const target = attentionEntries(owner, snapshot([question]))[0]!;
    expect(target.kind).toBe("question");
    const token = beginAttention(owner, target);
    expect(resolveAttention(token, owner, question.id, question, current, project)).toBe("matched");
    const preempted = makeThread({ activities: [...question.activities, requested] });
    expect(resolveAttention(token, owner, question.id, preempted, current, project)).toBe(
      "unavailable",
    );
    expect(resolveAttention(token, owner, question.id, null, current, project)).toBe("unavailable");
    expect(
      resolveAttention(
        token,
        owner,
        question.id,
        question,
        {
          ...current,
          actionsAvailable: false,
        },
        project,
      ),
    ).toBe("checking");
    beginAttention(owner, target);
    expect(resolveAttention(token, owner, question.id, question, current, project)).toBe(
      "unavailable",
    );
    expect(attentionEntries(paired("approve-only"), snapshot([question]))).toEqual([]);
    expect(attentionEntries(paired("read-only"), snapshot([thread]))).toEqual([]);
    expect(attentionEntries({ ...owner }, snapshot([thread]))).toEqual([]);
    expect(
      attentionEntries(owner, snapshot([{ ...thread, archivedAt: requested.createdAt }])),
    ).toEqual([]);
  });
});
