import { CommandId, EventId, type MessageId } from "@bigbud/contracts/core/baseSchemas.ts";
import type { ChatAttachment } from "@bigbud/contracts/orchestration/orchestration.attachments.ts";
import type { ProviderKind } from "@bigbud/contracts/orchestration/orchestration.provider.ts";
import type { OrchestrationThread } from "@bigbud/contracts/orchestration/orchestration.thread.ts";
import type { WorkspaceDestinationCandidate } from "@bigbud/contracts/orchestration/orchestration.workspaceDestination.ts";
import { WorkspaceIsolationProvider } from "@bigbud/contracts/server/rpc.workspaceAccess.ts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { OrchestrationEngineShape } from "../orchestration/Services/OrchestrationEngine.ts";
import { createThreadViaOrchestration } from "../orchestration-tools/ThreadOrchestrationTools.createThread.ts";
import { stableThreadToolId } from "../orchestration-tools/ThreadOrchestrationTools.origins.ts";
import { IMPLICIT_APPROVAL_EVENT_WINDOW } from "../orchestration-tools/ThreadCoordinationConfirmation.implicit.ts";
import type { OrchestrationEventStoreShape } from "../persistence/Services/OrchestrationEventStore.ts";
import type { ProjectionThreadWatchRepositoryShape } from "../persistence/Services/ProjectionThreadWatches.ts";
import type { ThreadDelegationRepositoryShape } from "../persistence/Services/ThreadDelegations.ts";
import type { ServerSettingsShape } from "../ws/serverSettings.ts";
import { mintWorkspaceFallbackAuthority } from "./WorkspaceFallback.authority.ts";
import {
  fallbackNotice,
  fallbackTitle,
  planWorkspaceFallback,
  type StartedFallback,
  tooManyNotice,
  WORKSPACE_FALLBACK_LIMIT,
} from "./WorkspaceFallback.logic.ts";
import type { WorkspaceDestinationResolver } from "./WorkspaceDestinationResolver.ts";
import {
  type WorkspaceRouteUnavailableReason,
  workspaceIsolationSupport,
} from "./WorkspaceRouteSupport.ts";
import { workspaceUserSegments } from "./WorkspaceTaskIntent.provenance.ts";
import { interpretWorkspaceRequest } from "./WorkspaceTaskIntent.ts";

export interface WorkspaceFallbackDeps {
  readonly engine: OrchestrationEngineShape;
  readonly delegations: ThreadDelegationRepositoryShape;
  readonly watches: ProjectionThreadWatchRepositoryShape;
  readonly events: Pick<OrchestrationEventStoreShape, "readThreadRecentUserTurnEvents">;
  readonly resolver: Pick<typeof WorkspaceDestinationResolver.Service, "search">;
  readonly settings: Pick<ServerSettingsShape, "getSettings">;
  readonly env?: NodeJS.ProcessEnv;
  readonly support?: typeof workspaceIsolationSupport;
}
export interface WorkspaceFallbackInput {
  readonly thread: OrchestrationThread;
  readonly provider: ProviderKind;
  readonly requestMessageId: MessageId | undefined;
  readonly attachments: ReadonlyArray<ChatAttachment> | undefined;
}

const target = (id: string | null | undefined) => id ?? "local";
const isIsolationProvider = Schema.is(WorkspaceIsolationProvider);

/**
 * Capability-only fallback for a non-isolated turn. Returns null to keep today's behavior,
 * or a server-authored notice after starting one ordinary thread per named registered project.
 * Never used for ambiguity, refusals, paths, hosts, transfers or threads it created itself.
 */
export function makeWorkspaceFallback(deps: WorkspaceFallbackDeps) {
  const env = deps.env ?? process.env;
  const support = deps.support ?? workspaceIsolationSupport;
  const run = Effect.fn("WorkspaceFallback.run")(
    function* ({ thread, provider, requestMessageId, attachments }: WorkspaceFallbackInput) {
      const pending = thread.pendingTurnStart;
      if (
        env.BIGBUD_DISABLE_WORKSPACE_ACCESS === "1" ||
        !requestMessageId ||
        !pending ||
        pending.messageId !== requestMessageId ||
        thread.parentThread ||
        thread.deletedAt ||
        thread.archivedAt ||
        thread.deletingAt ||
        (attachments?.length ?? 0) > 0 ||
        !deps.events.readThreadRecentUserTurnEvents
      )
        return null;
      if (!(yield* deps.settings.getSettings).workspaceFallbackThreads) return null;
      const history = yield* deps.events.readThreadRecentUserTurnEvents({
        threadId: thread.id,
        limit: IMPLICIT_APPROVAL_EVENT_WINDOW,
      });
      const start = history.findLast((e) => e.type === "thread.turn-start-requested");
      if (
        !start ||
        start.type !== "thread.turn-start-requested" ||
        start.payload.threadId !== thread.id ||
        start.payload.messageId !== requestMessageId ||
        (pending.requestedSequence !== undefined && pending.requestedSequence !== start.sequence)
      )
        return null;
      // Only the single verified user segment of this turn; never merged or quoted text.
      const origins = workspaceUserSegments(start, history);
      const [origin] = origins;
      if (!origin || origins.length !== 1 || origin.references?.length) return null;
      const plan = planWorkspaceFallback(origin.text, interpretWorkspaceRequest(origin));
      if (plan.kind === "none") return null;
      const resolved: Array<{ task: string; project: WorkspaceDestinationCandidate }> = [];
      for (const item of plan.targets) {
        const found = yield* deps.resolver.search(item.literal);
        // A truncated search can hide a second project with the same name.
        if (found.status !== "candidates" || found.truncated) return null;
        const name = item.literal.toLowerCase();
        const matches = found.candidates.filter((c) => c.title.toLowerCase() === name);
        const [project] = matches;
        // An unknown, duplicate, unavailable or home project keeps today's behavior.
        if (
          matches.length !== 1 ||
          !project ||
          project.status !== "available" ||
          // Saved remote hosts are not covered yet; their requests keep today's behavior.
          project.executionTargetId !== "local" ||
          project.projectId === thread.projectId ||
          resolved.some((r) => r.project.projectId === project.projectId)
        )
          return null;
        resolved.push({ task: item.task, project });
      }
      // A full-access session already reaches projects on its own runtime host natively.
      const runtimeHost = target(
        thread.providerRuntimeExecutionTargetId ?? thread.executionTargetId,
      );
      if (
        thread.runtimeMode === "full-access" &&
        resolved.some((r) => r.project.executionTargetId === runtimeHost)
      )
        return null;
      const checked = isIsolationProvider(provider)
        ? support({ platform: process.platform, arch: process.arch, provider })
        : null;
      // Only a fallback: where the direct isolated route is qualified, keep today's behavior.
      if (checked?.supported) return null;
      const reason: WorkspaceRouteUnavailableReason = checked?.reason ?? "provider-unqualified";
      if (resolved.length > WORKSPACE_FALLBACK_LIMIT)
        return { notice: tooManyNotice(resolved.map((r) => r.project.title)) };
      const started: StartedFallback[] = [];
      const failed: string[] = [];
      for (const { task, project } of resolved) {
        const key = `workspace-fallback:${start.eventId}:${project.projectId}`;
        const title = fallbackTitle(task);
        const result = yield* createThreadViaOrchestration({
          orchestrationEngine: deps.engine,
          threadDelegationRepository: deps.delegations,
          projectionThreadWatchRepository: deps.watches,
          callerThreadId: thread.id,
          sourceMessageId: requestMessageId,
          invocationId: key,
          title,
          task,
          projectId: project.projectId,
          watchForCompletion: true,
          serverAuthority: mintWorkspaceFallbackAuthority(
            start.eventId,
            thread.id,
            project.projectId,
          ),
        }).pipe(Effect.orElseSucceed(() => null));
        if (!result || !("childThreadId" in result)) {
          failed.push(project.title);
          continue;
        }
        started.push({
          projectTitle: project.title,
          childThreadId: result.childThreadId,
          title,
          replayed: result.replayed,
        });
        yield* deps.engine
          .dispatch({
            type: "thread.activity.append",
            threadId: thread.id,
            createdAt: start.occurredAt,
            commandId: CommandId.make(stableThreadToolId("command", `${key}:activity`)),
            activity: {
              id: EventId.make(stableThreadToolId("activity", `${key}:activity`)),
              tone: "info",
              kind: "workspace.fallback.started",
              summary: `Started in a new thread in ${project.title}`,
              payload: {
                projectId: project.projectId,
                childThreadId: result.childThreadId,
                reason,
              },
              turnId: null,
              createdAt: start.occurredAt,
            },
          })
          .pipe(Effect.ignore);
      }
      return { notice: fallbackNotice(reason, started, failed), started, reason };
    },
    // A failure before any thread starts keeps today's behavior.
    Effect.catch(() => Effect.succeed(null)),
  );
  return { run };
}
export type WorkspaceFallback = ReturnType<typeof makeWorkspaceFallback>;
