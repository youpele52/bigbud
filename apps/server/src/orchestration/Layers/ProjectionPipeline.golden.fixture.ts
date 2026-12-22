/**
 * A fixed event log that covers every projected event type. `ProjectionPipeline.golden.test.ts`
 * replays it and compares the resulting projections with a recorded digest.
 *
 * Never change recorded events: append new ones, or the digest stops proving anything about them.
 */
import { OrchestrationEvent } from "@bigbud/contracts";
import { Schema } from "effect";

/** Event types no projector reads. A type here must stay unprojected. */
export const UNPROJECTED_EVENT_TYPES = [
  "thread.queued-prompt-flush-cancelled",
  "thread.shell-run-requested",
  "thread.user-input-response-requested",
  "thread.checkpoint-revert-requested",
  "thread.path-checkpoint-capture-requested",
  "thread.path-checkpoint-restore-requested",
] as const;

const PROJECT = "golden-project";
const OTHER_PROJECT = "golden-project-deleted";
const MAIN = "golden-main";
const CHILD = "golden-child";
const GONE = "golden-gone";
const model = { provider: "codex", model: "gpt-5.4" };
const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();

const operation = (state: string, minute: number) => ({
  operationId: "golden-operation",
  action: "stop",
  reservedPromptIds: [],
  sessionEpoch: 1,
  expectedTurnId: "golden-turn-1",
  strategy: "stop-session",
  state,
  requestedAt: at(40),
  updatedAt: at(minute),
});
const session = (status: string, activeTurnId: string | null, minute: number) => ({
  threadId: MAIN,
  status,
  providerName: "codex",
  runtimeMode: "full-access",
  activeTurnId,
  sessionEpoch: 1,
  lastError: null,
  updatedAt: at(minute),
});
const activity = (id: string, kind: string, minute: number, payload: unknown, extra = {}) => ({
  threadId: MAIN,
  activity: {
    id: `golden-activity-${id}`,
    tone: "info",
    kind,
    summary: kind,
    payload,
    turnId: "golden-turn-1",
    createdAt: at(minute),
    ...extra,
  },
});
const message = (id: string, role: string, minute: number, extra = {}) => ({
  threadId: MAIN,
  messageId: `golden-message-${id}`,
  role,
  text: `Golden ${role} ${id}`,
  turnId: role === "assistant" ? "golden-turn-1" : null,
  streaming: false,
  createdAt: at(minute),
  updatedAt: at(minute),
  ...extra,
});
const thread = (threadId: string, projectId: string, minute: number, extra = {}) => ({
  threadId,
  projectId,
  title: threadId,
  modelSelection: model,
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: null,
  worktreePath: null,
  createdAt: at(minute),
  updatedAt: at(minute),
  ...extra,
});
const project = (projectId: string, minute: number) => ({
  projectId,
  title: projectId,
  workspaceRoot: `/golden/${projectId}`,
  defaultModelSelection: model,
  scripts: [],
  createdAt: at(minute),
  updatedAt: at(minute),
});
const prompt = (id: string, minute: number) => ({
  threadId: MAIN,
  prompt: { id: `golden-prompt-${id}`, text: `Queued ${id}`, createdAt: at(minute) },
});
const checkpoint = (turn: number, minute: number) => ({
  threadId: MAIN,
  turnId: `golden-turn-${turn}`,
  checkpointTurnCount: turn,
  checkpointRef: `refs/golden/${turn}`,
  status: "ready",
  files: [{ path: "a.ts", kind: "modified", additions: turn, deletions: 0 }],
  assistantMessageId: turn === 1 ? "golden-message-answer" : null,
  completedAt: at(minute),
});
const task = (id: string, minute: number) => ({
  id: `golden-task-${id}`,
  status: "inProgress",
  subject: `Task ${id}`,
  createdAt: at(minute),
  updatedAt: at(minute),
});
const freshness = { sequence: 1, observedAt: at(26) };

/** `[type, aggregate id, payload]`, one minute apart. */
const LOG: ReadonlyArray<readonly [string, string, unknown]> = [
  ["project.created", PROJECT, project(PROJECT, 0)],
  ["project.meta-updated", PROJECT, { projectId: PROJECT, title: "Renamed", updatedAt: at(1) }],
  ["project.deletion-requested", PROJECT, { projectId: PROJECT, deletingAt: at(2) }],
  ["project.deletion-failed", PROJECT, { projectId: PROJECT, updatedAt: at(3) }],
  ["project.created", OTHER_PROJECT, project(OTHER_PROJECT, 4)],
  ["thread.created", MAIN, thread(MAIN, PROJECT, 5)],
  [
    "thread.created",
    CHILD,
    thread(CHILD, PROJECT, 6, {
      parentThread: { threadId: MAIN, projectId: PROJECT, title: MAIN },
    }),
  ],
  ["thread.created", GONE, thread(GONE, OTHER_PROJECT, 7)],
  ["thread.meta-updated", MAIN, { threadId: MAIN, title: "Main", updatedAt: at(8) }],
  [
    "thread.runtime-mode-set",
    MAIN,
    { threadId: MAIN, runtimeMode: "approval-required", updatedAt: at(9) },
  ],
  [
    "thread.interaction-mode-set",
    MAIN,
    { threadId: MAIN, interactionMode: "plan", updatedAt: at(10) },
  ],
  [
    "thread.provider-modes-set",
    CHILD,
    {
      threadId: CHILD,
      selection: {},
      runtimeMode: "full-access",
      interactionMode: "default",
      updatedAt: at(11),
    },
  ],
  ["thread.message-sent", MAIN, message("question", "user", 12)],
  [
    "thread.turn-start-requested",
    MAIN,
    {
      threadId: MAIN,
      messageId: "golden-message-question",
      modelSelection: model,
      runtimeMode: "full-access",
      interactionMode: "default",
      createdAt: at(13),
    },
  ],
  [
    "thread.session-set",
    MAIN,
    { threadId: MAIN, session: session("running", "golden-turn-1", 14) },
  ],
  ["thread.message-sent", MAIN, message("answer", "assistant", 15, { streaming: true })],
  ["thread.message-sent", MAIN, message("answer", "assistant", 16, { replace: true })],
  ["thread.activity-appended", MAIN, activity("tool", "tool.completed", 17, {}, { sequence: 3 })],
  [
    "thread.activity-appended",
    MAIN,
    activity("usage", "context-window.updated", 18, {
      accounting: {
        provider: "codex",
        model: "gpt-5.4",
        interactionMode: "default",
        scope: "turn",
        scopeId: "golden-turn-1",
        processedTokens: 120,
        inputTokens: 100,
        outputTokens: 20,
        finalized: true,
      },
    }),
  ],
  [
    "thread.activity-appended",
    MAIN,
    activity("approval", "approval.requested", 19, { requestId: "golden-approval" }),
  ],
  [
    "thread.approval-response-requested",
    MAIN,
    {
      threadId: MAIN,
      requestId: "golden-approval",
      decision: "accept",
      createdAt: at(20),
    },
  ],
  [
    "thread.activity-appended",
    MAIN,
    activity("approval-open", "approval.requested", 21, { requestId: "golden-approval-open" }),
  ],
  [
    "thread.activity-appended",
    MAIN,
    activity("input", "user-input.requested", 22, {
      requestId: "golden-input",
      questions: [
        {
          id: "q",
          header: "Header",
          question: "Which one?",
          options: [
            { label: "A", description: "First" },
            { label: "B", description: "Second" },
          ],
        },
      ],
    }),
  ],
  [
    "thread.proposed-plan-upserted",
    MAIN,
    {
      threadId: MAIN,
      proposedPlan: {
        id: "golden-plan",
        turnId: "golden-turn-1",
        planMarkdown: "# Plan",
        implementedAt: null,
        implementationThreadId: null,
        createdAt: at(23),
        updatedAt: at(23),
      },
    },
  ],
  [
    "thread.task-upserted",
    MAIN,
    { threadId: MAIN, task: { ...task("one", 24), source: "lifecycle", freshness } },
  ],
  [
    "thread.task-upserted",
    MAIN,
    { threadId: MAIN, task: { ...task("two", 25), source: "lifecycle", freshness } },
  ],
  [
    "thread.task-removed",
    MAIN,
    {
      threadId: MAIN,
      taskId: "golden-task-two",
      source: "lifecycle",
      freshness: { sequence: 2, observedAt: at(27) },
      replacement: "explicit",
    },
  ],
  ["thread.turn-diff-completed", MAIN, checkpoint(1, 28)],
  [
    "thread.turn-settled",
    MAIN,
    {
      threadId: MAIN,
      turnId: "golden-turn-1",
      outcome: "completed",
      sessionEpoch: 1,
      completedAt: at(29),
    },
  ],
  [
    "thread.session-set",
    MAIN,
    { threadId: MAIN, session: session("running", "golden-turn-2", 30) },
  ],
  ["thread.turn-diff-completed", MAIN, checkpoint(2, 31)],
  ["thread.reverted", MAIN, { threadId: MAIN, turnCount: 1 }],
  ["thread.prompt-queued", MAIN, prompt("one", 33)],
  ["thread.prompt-queued", MAIN, prompt("two", 34)],
  ["thread.prompt-queued", MAIN, prompt("three", 35)],
  ["thread.queued-prompt-removed", MAIN, { threadId: MAIN, messageId: "golden-prompt-one" }],
  ["thread.queued-prompts-flushed", MAIN, { threadId: MAIN, messageIds: ["golden-prompt-two"] }],
  [
    "thread.turn-interrupt-requested",
    MAIN,
    { threadId: MAIN, turnId: "golden-turn-1", createdAt: at(38) },
  ],
  [
    "thread.turn-steer-requested",
    MAIN,
    { threadId: MAIN, queuedPromptIds: ["golden-prompt-three"], createdAt: at(39) },
  ],
  [
    "thread.session-stop-requested",
    MAIN,
    { threadId: MAIN, operation: operation("requested", 40), createdAt: at(40) },
  ],
  ["thread.turn-control-set", MAIN, { threadId: MAIN, operation: operation("completed", 41) }],
  [
    "thread.turn-start-requested",
    CHILD,
    {
      threadId: CHILD,
      messageId: "golden-message-child",
      runtimeMode: "full-access",
      interactionMode: "default",
      createdAt: at(42),
    },
  ],
  [
    "thread.turn-start-failed",
    CHILD,
    {
      threadId: CHILD,
      context: "provider-turn-start",
      detail: "Golden failure",
      unboundRequestAt: at(42),
      messageId: "golden-message-child",
      createdAt: at(43),
    },
  ],
  [
    "thread.recovery-updated",
    CHILD,
    {
      threadId: CHILD,
      recovery: {
        status: "awaiting-user",
        reason: "backend-restarted",
        toolSummary: null,
        attempt: 1,
        provider: "codex",
        messageId: "golden-message-child",
        updatedAt: at(44),
      },
      createdAt: at(44),
    },
  ],
  [
    "thread.organization-updated",
    CHILD,
    {
      threadId: CHILD,
      organization: { state: "later", revision: 1, changedAt: at(45), snooze: null },
      reason: "move",
      source: "deliberate",
    },
  ],
  ["thread.pinned", MAIN, { threadId: MAIN, pinnedAt: at(46), updatedAt: at(46) }],
  ["thread.archived", CHILD, { threadId: CHILD, archivedAt: at(47), updatedAt: at(47) }],
  ["thread.pinned", CHILD, { threadId: CHILD, pinnedAt: at(48), updatedAt: at(48) }],
  ["thread.unpinned", CHILD, { threadId: CHILD, updatedAt: at(49) }],
  ["thread.unarchived", CHILD, { threadId: CHILD, updatedAt: at(50) }],
  ["thread.deletion-requested", MAIN, { threadId: MAIN, deletingAt: at(51) }],
  ["thread.deletion-failed", MAIN, { threadId: MAIN, updatedAt: at(52) }],
  ["thread.deleted", GONE, { threadId: GONE, threadIds: [GONE], deletedAt: at(53) }],
  ["project.deleted", OTHER_PROJECT, { projectId: OTHER_PROJECT, deletedAt: at(54) }],
];

const decodeEvent = Schema.decodeUnknownSync(OrchestrationEvent);

export const goldenEvents = (): ReadonlyArray<OrchestrationEvent> =>
  LOG.map(([type, aggregateId, payload], index) =>
    decodeEvent({
      sequence: index + 1,
      type,
      eventId: `golden-event-${index}`,
      aggregateKind: type.startsWith("project.") ? "project" : "thread",
      aggregateId,
      occurredAt: at(index),
      commandId: `golden-command-${index}`,
      causationEventId: null,
      correlationId: null,
      metadata: {},
      payload,
    }),
  );
