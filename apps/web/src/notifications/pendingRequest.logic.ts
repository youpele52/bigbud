import type { GetSelectedThreadDetailResult } from "@bigbud/contracts";
import type {
  PermissionRequestTimeoutAction,
  PermissionRequestToastLifetimeSeconds,
} from "@bigbud/contracts/settings";
import { describePendingApproval } from "@bigbud/ui/pendingApprovalCopy";
import { derivePendingApprovals, derivePendingUserInputs } from "../logic/session";
import { isVisibleThread } from "../logic/thread/threadVisibility.logic";
import type { Thread } from "../models/types";
import type { ThreadHydration } from "../stores/main/main.store";

const QUESTION_SUMMARY_MAX_CHARS = 140;

export interface PendingRequestCandidate {
  threadId: Thread["id"];
  threadTitle: string;
  requestId: string;
  kind: "approval" | "question";
  summary: string;
  autoApproves: boolean;
}

type PendingRequest = Pick<
  PendingRequestCandidate,
  "requestId" | "kind" | "summary" | "autoApproves"
>;

/**
 * Threads update on every streamed token while their activities array stays the
 * same, so each array is only derived once.
 */
const pendingByActivities = new WeakMap<Thread["activities"], ReadonlyArray<PendingRequest>>();

function pendingRequests(activities: Thread["activities"]): ReadonlyArray<PendingRequest> {
  const cached = pendingByActivities.get(activities);
  if (cached) return cached;
  const requests: PendingRequest[] = [
    ...derivePendingApprovals(activities).map((approval) => ({
      requestId: approval.requestId,
      kind: "approval" as const,
      summary: describePendingApproval(approval).summary,
      autoApproves: approval.autoApproveAfterMs !== undefined,
    })),
    ...derivePendingUserInputs(activities).map((input) => ({
      requestId: input.requestId,
      kind: "question" as const,
      summary: trimSummary(input.questions[0]?.question ?? ""),
      autoApproves: false,
    })),
  ];
  pendingByActivities.set(activities, requests);
  return requests;
}

function trimSummary(text: string): string {
  const trimmed = text.trim();
  return trimmed.length <= QUESTION_SUMMARY_MAX_CHARS
    ? trimmed
    : `${trimmed.slice(0, QUESTION_SUMMARY_MAX_CHARS - 1).trimEnd()}…`;
}

const MAX_ALREADY_PENDING_QUESTIONS = 512;
const alreadyPendingQuestionIds = new Set<string>();

/**
 * Call before merging a saved-message jump's detail into a thread. The merge adds
 * pending questions without moving `threadHydrationById`, so before the first load
 * lands they would otherwise look new.
 */
export function markSearchDetailQuestionsAlreadyPending(
  detail: Pick<GetSelectedThreadDetailResult, "pendingUserInputs">,
  hydration: ThreadHydration | undefined,
): void {
  const status = hydration?.status;
  // A loaded thread already holds its pending questions; a new one there is live.
  if (status === "loaded" || status === "complete" || status === "loadingOlder") return;
  for (const { requestId } of detail.pendingUserInputs) {
    alreadyPendingQuestionIds.add(requestId);
    if (alreadyPendingQuestionIds.size > MAX_ALREADY_PENDING_QUESTIONS) {
      alreadyPendingQuestionIds.delete(alreadyPendingQuestionIds.values().next().value!);
    }
  }
}

/**
 * Which newly visible requests of a thread came from a detail load in this
 * update: `all` for a first load, `questions` for an older page.
 */
export type HydratedRequestScope = "all" | "questions";

/**
 * Requests that became pending between two snapshots of visible threads.
 * `hydratedThreads` are threads whose detail was loaded in this update: the
 * requests that load revealed were already pending, not new, so they are skipped.
 * This needs no clocks, so client/server clock skew cannot drop live requests.
 */
export function collectNewPendingRequestCandidates(
  previousThreads: ReadonlyArray<Thread>,
  nextThreads: ReadonlyArray<Thread>,
  { hydratedThreads }: { hydratedThreads: ReadonlyMap<string, HydratedRequestScope> },
): PendingRequestCandidate[] {
  const previousById = new Map(previousThreads.map((thread) => [thread.id, thread]));
  const candidates: PendingRequestCandidate[] = [];

  for (const thread of nextThreads) {
    const previous = previousById.get(thread.id);
    if (!previous || previous.activities === thread.activities) continue;
    if (!isVisibleThread(thread) || thread.archivedAt !== null) continue;
    const hydrated = hydratedThreads.get(thread.id);
    if (hydrated === "all") continue;

    const previousIds = new Set(pendingRequests(previous.activities).map((r) => r.requestId));
    for (const request of pendingRequests(thread.activities)) {
      if (previousIds.has(request.requestId)) continue;
      if (request.kind === "question") {
        if (hydrated === "questions" || alreadyPendingQuestionIds.has(request.requestId)) continue;
      }
      candidates.push({ ...request, threadId: thread.id, threadTitle: thread.title });
    }
  }

  return candidates;
}

/**
 * Threads whose detail load landed between two hydration snapshots. Re-syncing
 * an already loaded thread does not count, so its live requests still notify.
 *
 * An older-page load (`loadingOlder`) is scoped to questions: `mergeThreadDetail`
 * then keeps only transcript history activities, which include pending
 * `user-input.requested` entries but never `approval.requested`. An approval
 * arriving in that same update is therefore live.
 */
export function collectHydratedThreads(
  previous: Readonly<Record<string, ThreadHydration>>,
  next: Readonly<Record<string, ThreadHydration>>,
): Map<string, HydratedRequestScope> {
  const hydrated = new Map<string, HydratedRequestScope>();
  for (const [threadId, hydration] of Object.entries(next)) {
    if (hydration.status !== "loaded" && hydration.status !== "complete") continue;
    const before = previous[threadId]?.status;
    if (before === "loaded" || before === "complete") continue;
    hydrated.set(threadId, before === "loadingOlder" ? "questions" : "all");
  }
  return hydrated;
}

/** Every approval and question request ID that is currently pending. */
/** True while the thread has an unanswered approval or question (and so its own request toast). */
export function threadHasPendingRequest(thread: Pick<Thread, "activities">): boolean {
  return pendingRequests(thread.activities).length > 0;
}

export function collectPendingRequestIds(threads: ReadonlyArray<Thread>): Set<string> {
  const requestIds = new Set<string>();
  for (const thread of threads) {
    for (const request of pendingRequests(thread.activities)) requestIds.add(request.requestId);
  }
  return requestIds;
}

export function buildPendingRequestNotificationCopy(candidate: PendingRequestCandidate): {
  title: string;
  body: string;
} {
  return {
    title: candidate.kind === "approval" ? "Permission needed" : "Question from the agent",
    body: `${candidate.threadTitle} · ${candidate.summary}`,
  };
}

export function formatPermissionToastLifetime(
  seconds: PermissionRequestToastLifetimeSeconds,
): string {
  return seconds < 60 ? `${seconds}s` : `${seconds / 60} min`;
}

/** Static line under a permission toast that will answer itself. */
export function buildPermissionTimeoutNotice(
  action: Exclude<PermissionRequestTimeoutAction, "wait">,
  seconds: PermissionRequestToastLifetimeSeconds,
): string {
  const verb = action === "decline" ? "Declines" : "Approves once";
  return `${verb} in ${formatPermissionToastLifetime(seconds)} unless you respond`;
}
