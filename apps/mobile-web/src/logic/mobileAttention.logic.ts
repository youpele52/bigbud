import {
  isBuiltInChatsProject,
  type ApprovalRequestId,
  type OrchestrationReadModel,
  type OrchestrationThread,
  type ThreadId,
} from "@bigbud/contracts";
import {
  derivePendingApprovals,
  derivePendingUserInputs,
  MOBILE_THREAD_PREVIEW_LIMIT,
  sortThreads,
} from "../lib/mobileModels";
import { getReadOnlyThreadProvider } from "@bigbud/shared/providerLifecycle";
import type { StoredMobileSession } from "../lib/mobileSession";
import { getMobileSessionAuthority } from "../lib/mobileSessionAuthority";
import type { MobileRecoveryState } from "./mobileRecovery.types";

interface AttentionTarget {
  readonly threadId: ThreadId;
  readonly projectId: OrchestrationThread["projectId"];
  readonly kind: "approval" | "question";
  readonly requestId: ApprovalRequestId;
  readonly createdAt: string;
}

// One transient selection per admitted runtime. Neither request IDs nor credentials enter history.
const selections = new WeakMap<StoredMobileSession, { token: string; target: AttentionTarget }>();

export function pendingDecision(thread: OrchestrationThread | null) {
  const approval = thread ? (derivePendingApprovals(thread.activities)[0] ?? null) : null;
  const question =
    !approval && thread ? (derivePendingUserInputs(thread.activities)[0] ?? null) : null;
  return { approval, question };
}

function targetFor(
  thread: OrchestrationThread,
  scope: StoredMobileSession["scope"],
  decision: ReturnType<typeof pendingDecision>,
): AttentionTarget | null {
  if (
    thread.archivedAt ||
    thread.deletedAt ||
    thread.deletingAt ||
    thread.purpose === "side-chat" ||
    getReadOnlyThreadProvider(thread) !== null ||
    scope === "read-only"
  )
    return null;
  const request = decision.approval ?? (scope === "thread-control" ? decision.question : null);
  if (!request) return null;
  return {
    threadId: thread.id,
    projectId: thread.projectId,
    kind: decision.approval ? "approval" : "question",
    requestId: request.requestId,
    createdAt: request.createdAt,
  };
}

// Only cache the decision represented by immutable activity arrays, never a session,
// authority or action. Message streaming can replace a thread without changing its history.
const decisions = new WeakMap<
  OrchestrationThread["activities"],
  ReturnType<typeof pendingDecision>
>();
function summaryDecision(thread: OrchestrationThread) {
  const previous = decisions.get(thread.activities);
  if (previous) return previous;
  const decision = thread.activities.some(
    (a) => a.kind === "approval.requested" || a.kind === "user-input.requested",
  )
    ? pendingDecision(thread)
    : { approval: null, question: null };
  decisions.set(thread.activities, decision);
  return decision;
}

export function attentionEntries(
  session: StoredMobileSession | null,
  snapshot: OrchestrationReadModel,
) {
  const entries: Array<AttentionTarget & { title: string }> = [];
  if (!session || !getMobileSessionAuthority(session) || session.scope === "read-only")
    return entries;
  const threads = snapshot.threads.filter((thread) => {
    const { approval, question } = summaryDecision(thread);
    return approval || question;
  });
  if (!threads.length) return entries;
  const projects = snapshot.projects.filter((project) => !project.deletingAt);
  for (const thread of sortThreads({ ...snapshot, threads, projects })) {
    const target = targetFor(thread, session.scope, summaryDecision(thread));
    if (target) entries.push({ ...target, title: thread.title });
    if (entries.length >= MOBILE_THREAD_PREVIEW_LIMIT) break;
  }
  return entries;
}

export function beginAttention(session: StoredMobileSession, target: AttentionTarget) {
  const token = crypto.randomUUID();
  selections.set(session, { token, target });
  return token;
}

export function resolveAttention(
  token: unknown,
  session: StoredMobileSession | null,
  threadId: ThreadId,
  thread: OrchestrationThread | null,
  recovery: MobileRecoveryState,
  project: OrchestrationReadModel["projects"][number] | null,
  decision = pendingDecision(thread),
) {
  if (token === undefined) return "ordinary";
  const selection = session && selections.get(session);
  if (
    !session ||
    !selection ||
    selection.token !== token ||
    selection.target.threadId !== threadId ||
    !getMobileSessionAuthority(session)
  )
    return "unavailable";
  if (
    recovery.freshness !== "current" ||
    recovery.selectedThreadId !== threadId ||
    !recovery.actionsAvailable
  )
    return "checking";
  if (recovery.selectedThreadStatus !== "present" || thread?.id !== threadId) return "unavailable";
  if (selection.target.projectId !== thread.projectId) return "unavailable";
  if (
    !isBuiltInChatsProject(thread.projectId) &&
    (project?.id !== thread.projectId || project.deletedAt !== null || project.deletingAt)
  )
    return "unavailable";
  const current = targetFor(thread, session.scope, decision);
  const { target } = selection;
  return current &&
    current.kind === target.kind &&
    current.requestId === target.requestId &&
    current.createdAt === target.createdAt
    ? "matched"
    : "unavailable";
}
