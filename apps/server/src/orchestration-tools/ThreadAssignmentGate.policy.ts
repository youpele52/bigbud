import { ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import { OrchestrationEventStore } from "../persistence/Services/OrchestrationEventStore.ts";
import { WorkspaceIsolationSelection } from "../workspace-access/WorkspaceIsolationSelection.ts";
import { workspaceUserSegments } from "../workspace-access/WorkspaceTaskIntent.provenance.ts";
import {
  interpretWorkspaceRequest,
  isWorkspaceAssignment,
} from "../workspace-access/WorkspaceTaskIntent.ts";
import {
  IMPLICIT_APPROVAL_EVENT_WINDOW,
  latestUserRequestAttachments,
} from "./ThreadCoordinationConfirmation.implicit.ts";

export interface ServerAssignmentPolicy {
  /**
   * `projectId` is the target project of a `create_thread` or `send_thread_message` call; for a
   * send without it, the recipient's project is read from the projections.
   */
  readonly restricted: (
    caller: string,
    recipient?: string,
    projectId?: string,
  ) => Effect.Effect<boolean>;
}

// The legacy thread token and dynamic-tool dispatcher authenticate a caller, not an
// assignment. They cannot carry a worker pickup lease. Only the trusted worker
// coordinator can execute a scoped request or append its non-executable report.
export const makeServerAssignmentPolicy = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const events = Option.getOrUndefined(yield* Effect.serviceOption(OrchestrationEventStore));
  const selection = Option.getOrUndefined(yield* Effect.serviceOption(WorkspaceIsolationSelection));
  const restricted = Effect.fn("ThreadAssignmentGate.restricted")(
    function* (caller: string, recipient?: string, projectId?: string) {
      const target = recipient ?? caller;
      const configured = process.env.BIGBUD_ISOLATED_CODEX_THREAD_ID;
      if (
        !caller ||
        !target ||
        configured === caller ||
        configured === target ||
        selection?.selected(caller) ||
        selection?.selected(target)
      )
        return true;
      // Check both directions: neither recursion by an assigned child nor a queued
      // message into a scoped recipient may escape via a parent/child messaging line.
      const rows = yield* sql`SELECT 1 WHERE
 EXISTS(SELECT 1 FROM workspace_tasks WHERE thread_id IN (${caller},${target})) OR
 EXISTS(SELECT 1 FROM thread_assignment_slots WHERE worker_id IN (${caller},${target})) OR
 EXISTS(SELECT 1 FROM provider_session_runtime WHERE thread_id IN (${caller},${target})
 AND (json_extract(resume_cursor_json,'$.isolatedCodex')=1 OR
      json_extract(resume_cursor_json,'$.isolatedClaude')=1 OR
      json_extract(resume_cursor_json,'$.isolatedCopilot')=1 OR
      json_extract(resume_cursor_json,'$.isolatedPi')=1))`;
      if (rows.length) return true;
      // Unsupported worker requests may fail before creating a task or slot. The
      // original user turn can only close the fallback here, never authorize one.
      if (!events?.readThreadRecentUserTurnEvents) return false;
      const history = yield* events.readThreadRecentUserTurnEvents({
        threadId: ThreadId.make(caller),
        limit: IMPLICIT_APPROVAL_EVENT_WINDOW,
      });
      // A project the user's own latest request attached (the provenance implicit approval
      // uses) is a direct target with its own provider, not a scoped worker: creating or
      // messaging a thread there skips only the wording check below, never an isolation check.
      // A recipient being deleted or archived is no live target, so it keeps the wording check.
      const attachedProjects = new Set(
        (
          latestUserRequestAttachments({
            callerThreadId: ThreadId.make(caller),
            events: history,
          }) ?? []
        ).flatMap((attachment) => (attachment.type === "project" ? [attachment.projectId] : [])),
      );
      if (attachedProjects.size > 0) {
        const targetProject =
          projectId ??
          (recipient
            ? (yield* sql<{ readonly projectId: string }>`SELECT project_id AS "projectId"
 FROM projection_threads WHERE thread_id = ${recipient} AND deleted_at IS NULL
 AND deleting_at IS NULL AND archived_at IS NULL`)[0]?.projectId
            : undefined);
        if (targetProject !== undefined && attachedProjects.has(targetProject)) return false;
      }
      const start = history.findLast((event) => event.type === "thread.turn-start-requested");
      if (!start || start.type !== "thread.turn-start-requested") return false;
      return workspaceUserSegments(start, history).some((segment) => {
        const intent = interpretWorkspaceRequest(segment);
        return (
          (intent.kind === "clarify" && isWorkspaceAssignment(segment.text)) ||
          (intent.kind === "new" && intent.clauses.some((clause) => clause.workers > 0))
        );
      });
    },
    Effect.orElseSucceed(() => true),
  );
  return { restricted } satisfies ServerAssignmentPolicy;
});
