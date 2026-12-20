import { CommandId, EventId, ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import { Effect, Option } from "effect";
import type * as SqlClient from "effect/sql/SqlClient";
import type { OrchestrationEngineShape } from "../orchestration/Services/OrchestrationEngine.ts";
import { stableThreadToolId } from "../orchestration-tools/ThreadOrchestrationTools.origins.ts";
import type { ProviderSessionDirectoryShape } from "../provider/Services/ProviderSessionDirectory.ts";
import { isIsolatedCursor } from "../provider/Layers/Codex/Adapter.destination.ts";
import type { ServerSettingsShape } from "../ws/serverSettings.ts";
import { lookupWorkspaceCatalogReference } from "./WorkspaceCatalog.ts";
import { hasWorkspacePins } from "./WorkspaceCatalogPins.ts";
import type { WorkspaceIsolationSelection } from "./WorkspaceIsolationSelection.ts";
import { privateProvider } from "./WorkspacePrivateRuntime.ts";
import type { WorkspaceTaskAccess } from "./WorkspaceTaskAccess.ts";
import type { TaskRef } from "./WorkspaceTaskAccess.types.ts";
import type { WorkspaceUserSegment } from "./WorkspaceTaskIntent.provenance.ts";

export type PrivateParent = "claudeAgent" | "copilot" | "pi";
const denied = () => Effect.fail(new Error("Private report delivery not authorized."));

// A server-issued slot marker distinguishes a private assignment even if the
// caller later switches providers. The slot digest separately binds the provider.
export function privateSlot(id: string) {
  if (id.startsWith("private:claudeAgent:")) return "claudeAgent" as const;
  if (id.startsWith("private:copilot:")) return "copilot" as const;
  if (id.startsWith("private:pi:")) return "pi" as const;
  return undefined;
}

export const verifyPrivateReport = Effect.fn("WorkspaceWorker.verifyPrivateReport")(function* (
  sql: SqlClient.SqlClient,
  access: typeof WorkspaceTaskAccess.Service,
  isolation: typeof WorkspaceIsolationSelection.Service | undefined,
  settings: ServerSettingsShape | undefined,
  directory: ProviderSessionDirectoryShape | undefined,
  provider: PrivateParent,
  origin: WorkspaceUserSegment,
  recipientId: string,
  backendId: string,
) {
  const threadId = ThreadId.make(origin.threadId);
  if (
    !isolation ||
    isolation.disabled ||
    !directory ||
    !settings ||
    process.env.BIGBUD_DISABLE_WORKSPACE_ACCESS === "1" ||
    !isolation.confirmed(threadId) ||
    isolation.providerFor(threadId) !== provider ||
    !isolation.confirmed(recipientId) ||
    isolation.providerFor(recipientId) !== "codex"
  )
    return yield* denied();
  const { providers } = yield* settings.getSettings;
  if (!providers[provider].enabled || !providers.codex.enabled) return yield* denied();
  const binding = Option.getOrUndefined(yield* directory.getBinding(threadId));
  if (
    !binding ||
    binding.threadId !== threadId ||
    binding.provider !== provider ||
    privateProvider(binding.resumeCursor) !== provider ||
    isIsolatedCursor(binding.resumeCursor) ||
    binding.runtimeMode !== "approval-required" ||
    (binding.providerRuntimeExecutionTargetId ?? binding.executionTargetId ?? "local") !==
      "local" ||
    (binding.workspaceExecutionTargetId ?? binding.executionTargetId ?? "local") !== "local"
  )
    return yield* denied();
  const recipient = Option.getOrUndefined(yield* directory.getBinding(ThreadId.make(recipientId)));
  if (
    recipient &&
    (recipient.threadId !== recipientId ||
      recipient.provider !== "codex" ||
      !isIsolatedCursor(recipient.resumeCursor) ||
      privateProvider(recipient.resumeCursor) ||
      recipient.runtimeMode !== "approval-required" ||
      (recipient.providerRuntimeExecutionTargetId ?? recipient.executionTargetId ?? "local") !==
        "local")
  )
    return yield* denied();
  for (const reference of origin.references ?? []) {
    if (
      reference.workspace?.destinationId.startsWith("catalog:") &&
      (!hasWorkspacePins(access) ||
        !(yield* lookupWorkspaceCatalogReference(access, { threadId, backendId }, reference)))
    )
      return yield* denied();
  }
  // Recheck durable rows, not just the startup cache. A target with no prior
  // runtime binding is eligible only via its explicit desktop confirmation.
  const rows = yield* sql`SELECT 1 FROM workspace_isolation_fences WHERE
    (thread_id=${threadId} AND provider=${provider}) OR (thread_id=${recipientId} AND provider='codex')`;
  if (rows.length !== 2) return yield* denied();
});

// No pre-send private session survives restart. Retire only the exact old
// reservation and revision; never cancel a newer task or a running worker.
export const cancelPrivateReservation = Effect.fn("WorkspaceWorker.cancelPrivateReservation")(
  function* (
    sql: SqlClient.SqlClient,
    access: typeof WorkspaceTaskAccess.Service,
    engine: OrchestrationEngineShape,
    ref: TaskRef,
    assignmentId: string,
  ) {
    const cancelled = yield* sql.withTransaction(
      Effect.gen(function* () {
        const rows =
          yield* sql`SELECT 1 FROM thread_assignment_slots WHERE assignment_id=${assignmentId}
      AND backend_id=${ref.backendId} AND caller_id=${ref.threadId} AND parent_task_id=${ref.taskId}
      AND parent_revision=${ref.revision} AND started_at IS NULL AND delivered_at IS NULL`;
        if (!rows.length) return false;
        yield* access.revoke(ref);
        return true;
      }),
    );
    if (!cancelled) return;
    const key = `${assignmentId}:private-restart`;
    const createdAt = new Date().toISOString();
    yield* engine.dispatch({
      type: "thread.activity.append",
      threadId: ThreadId.make(ref.threadId),
      createdAt,
      commandId: CommandId.make(stableThreadToolId("command", key)),
      activity: {
        id: EventId.make(stableThreadToolId("activity", key)),
        tone: "info",
        kind: "workspace.worker.cancelled",
        summary:
          "Isolated assignment cancelled after restart. No worker was started. Send a new explicit request to retry.",
        payload: { assignmentId },
        turnId: null,
        createdAt,
      },
    });
  },
);
