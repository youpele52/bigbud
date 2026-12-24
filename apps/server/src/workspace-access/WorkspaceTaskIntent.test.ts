import { ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import { describe, expect, it } from "vitest";
import {
  flushedEvent,
  messageEvent,
  queuedPromptEvent,
  segment,
  turnStartEvent,
} from "../orchestration-tools/ThreadCoordinationConfirmation.test.helpers.ts";
import { interpretWorkspaceRequest } from "./WorkspaceTaskIntent.ts";
import { workspaceUserSegments } from "./WorkspaceTaskIntent.provenance.ts";

const threadId = ThreadId.make("thread-a");
const origin = {
  threadId,
  commandId: "client-command",
  messageId: "msg",
  sourceSequence: 4,
  turnSequence: 5,
};
const interpret = (text: string) => interpretWorkspaceRequest({ ...origin, text });

describe("workspace intent", () => {
  it.each([
    ["Please fix the editor in Wordsmith.", "edit", "Wordsmith", 0],
    ['edit "/tmp/note.txt" to correct spelling', "edit", "/tmp/note.txt", 0],
    ['create /tmp/example.txt containing "hello"', "create", "/tmp/example.txt", 0],
    ["read src/index.ts in @Wordsmith and summarize it", "inspect", "Wordsmith", 0],
    ["go to @Wordsmith and fix the editor", "edit", "Wordsmith", 0],
    ['Inspect "my project"', "inspect", "my project", 0],
    ["ask a worker to inspect B", "inspect", "B", 1],
    ["Create a thread in B to inspect src/index.ts", "inspect", "B", 1],
    ["list the files in @Wordsmith", "list", "Wordsmith", 0],
    ["list /var/log on staging", "list", "/var/log", 0],
    ["create a thread in B to fix it", "edit", "B", 1],
    ["start two threads to review B", "inspect", "B", 2],
    ["   read B, don’t edit it", "inspect", "B", 0],
    ["read /srv/app/config.json on staging", "inspect", "/srv/app/config.json", 0],
    ["edit C:\\repo\\src\\a.ts on windows", "edit", "C:\\repo\\src\\a.ts", 0],
    ["copy /srv/report on staging to /Users/me/report", "copy", "/srv/report", 0],
  ] as const)("binds %s to the original target span", (text, action, literal, workers) => {
    const result = interpret(text);
    expect(result.kind).toBe("new");
    if (result.kind !== "new") return;
    expect(result.clauses).toMatchObject([{ action, workers }]);
    const ref = result.clauses[0]?.targets[0];
    expect(ref?.literal).toBe(literal);
    expect(text.slice(ref?.start, ref?.end)).toBe(literal);
  });
  it.each(["inspect", "fix"])(
    "keeps the explicit recipient, worktree and exact file for %s",
    (verb) => {
      const recipientId = "12345678-9abc-4def-8123-456789abcdef";
      const objective = `${verb} main.ts in worktree /absolute/path in Target`;
      const text = `ask thread ${recipientId} to ${objective}`;
      expect(interpret(text)).toMatchObject({
        kind: "new",
        clauses: [
          {
            recipientId,
            objective,
            workers: 1,
            action: verb === "fix" ? "edit" : "inspect",
            targets: [
              {
                relative: "main.ts",
                worktreePath: "/absolute/path",
                literal: "Target",
                start: text.indexOf("Target"),
                end: text.length,
              },
            ],
          },
        ],
      });
    },
  );
  it.each([
    "Inspect B and edit C then verify C",
    "Inspect B, then only edit C and verify C",
    "Inspect B; but edit C only, verify C",
    "Inspect B and then edit C, then check C",
  ])("keeps each action and span in %s", (text) => {
    const result = interpret(text);
    expect(result).toMatchObject({
      kind: "new",
      clauses: [{ action: "inspect" }, { action: "edit" }, { action: "inspect" }],
    });
    if (result.kind === "new")
      expect(
        result.clauses.flatMap((c) => c.targets.map((t) => text.slice(t.start, t.end))),
      ).toEqual(["B", "C", "C"]);
  });
  it.each([
    "compare B and C but only fix C and do not edit B",
    "never change B, compare B and C, fix C only",
  ])("binds negative qualifiers only to existing inspections in %s", (text) => {
    expect(interpret(text)).toMatchObject({
      kind: "new",
      clauses: [
        { action: "inspect", readOnly: true, targets: [{ literal: "B" }] },
        { action: "inspect", readOnly: false, targets: [{ literal: "C" }] },
        { action: "edit", targets: [{ literal: "C" }] },
      ],
    });
  });
  it("does not split a quoted target at an embedded conjunction", () => {
    expect(interpret('inspect "Docs and fix C" and read B')).toMatchObject({
      kind: "new",
      clauses: [{ targets: [{ literal: "Docs and fix C" }] }, { targets: [{ literal: "B" }] }],
    });
  });
  it.each([
    "read B and don't edit it",
    "inspect B but never edit B",
    "only inspect B",
    "read B only",
  ])("keeps %s explicitly read-only", (text) => {
    expect(interpret(text)).toMatchObject({
      kind: "new",
      clauses: [{ readOnly: true, action: "inspect" }],
    });
  });
  it("keeps independent read and edit scopes", () => {
    const text = "Compare B and C, fix C only";
    expect(interpret(text)).toMatchObject({
      kind: "new",
      clauses: [
        { action: "inspect", targets: [{ literal: "B" }, { literal: "C" }] },
        { action: "edit", targets: [{ literal: "C" }], workers: 0 },
      ],
    });
  });
  it.each([
    "only edit B and fix C",
    "fix B only, create /tmp/new",
    "inspect B and edit C unless told otherwise",
    "edit C but never edit B",
    "compare B and C but do not modify D",
    "read B and never edit it or C",
    "don't edit B",
    "fix B, don't edit it",
    "the README says ‘edit B’",
    "edit B if needed",
    "edit B or C",
    "edit B\nexcept secrets",
    "fix it",
    "Fix B; maybe delegate",
    "you might edit B",
    "read B, not C",
    "`edit B`",
    "fix B,,edit C",
    "edit B,",
    "go to B and fix it or C",
  ])("does not grant uncertain instruction %s", (text) => {
    expect(interpret(text).kind).toBe("clarify");
  });
  it("does not give a new grant for follow-ups or closure", () => {
    expect(interpret("try the other approach").kind).toBe("continue");
    expect(interpret("done").kind).toBe("close");
  });
});

describe("trusted admission", () => {
  const start = (commandId: string) => {
    const event = turnStartEvent({ threadId, commandId, sequence: 5, messageId: "msg" });
    if (event.type !== "thread.turn-start-requested") throw new Error("invalid start");
    return event;
  };
  const message = (commandId: string) =>
    messageEvent({ threadId, sequence: 4, messageId: "msg", commandId, text: "edit B" });
  it("requires exact user command and turn", () => {
    expect(workspaceUserSegments(start("client-command"), [message("client-command")])).toEqual([
      { ...origin, text: "edit B" },
    ]);
    expect(workspaceUserSegments(start("client-command"), [message("old")])).toEqual([]);
    expect(workspaceUserSegments(start("provider:call"), [message("provider:call")])).toEqual([]);
  });
  it("uses original queue segments, not rewritten text or mixed origins", () => {
    const commandId = "queue-flush:v2:attempt";
    const delivery = [
      flushedEvent({ threadId, commandId, sequence: 3, messageIds: ["msg", "more"] }),
      message(commandId),
    ];
    const first = queuedPromptEvent({ threadId, sequence: 1, promptId: "msg", text: "read B" });
    const more = { threadId, sequence: 2, promptId: "more", text: "read C" };
    expect(
      workspaceUserSegments(start(commandId), [first, queuedPromptEvent(more), ...delivery]).map(
        (x) => x.text,
      ),
    ).toEqual(["read B", "read C"]);
    expect(
      workspaceUserSegments(start(commandId), [
        first,
        queuedPromptEvent({
          ...more,
          originSegments: [segment("ordinaryUser", "user", "read C")],
          alreadySent: true,
        }),
        ...delivery,
      ]),
    ).toEqual([]);
    expect(workspaceUserSegments(start(commandId), delivery)).toEqual([]);
  });
});
