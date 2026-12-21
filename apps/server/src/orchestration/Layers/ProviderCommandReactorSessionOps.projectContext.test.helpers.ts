import { ProjectId, ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import type { ChatAttachment } from "@bigbud/contracts/orchestration/orchestration.attachments.ts";
import { OrchestrationProject } from "@bigbud/contracts/orchestration/orchestration.project.ts";
import { OrchestrationThread } from "@bigbud/contracts/orchestration/orchestration.thread.ts";
import { Effect, Schema } from "effect";

import type { ProjectContextEngine } from "./ProviderCommandReactorSessionOps.projectContext.ts";
import type { ProjectLocationContext } from "./ProviderCommandReactorSessionOps.projectContext.location.ts";

export const createdAt = "2026-12-21T00:00:00.000Z";
export const currentThreadId = ThreadId.make("current-thread");

export function makeProject(
  id: string,
  overrides: Partial<Record<keyof OrchestrationProject, unknown>> = {},
): OrchestrationProject {
  return Schema.decodeUnknownSync(OrchestrationProject)({
    id,
    title: `Project ${id}`,
    workspaceRoot: `/work/${id}`,
    defaultModelSelection: null,
    scripts: [],
    createdAt,
    updatedAt: createdAt,
    deletedAt: null,
    ...overrides,
  });
}

export function makeThread(
  id: string,
  projectId: string,
  overrides: Partial<Record<keyof OrchestrationThread, unknown>> = {},
): OrchestrationThread {
  return Schema.decodeUnknownSync(OrchestrationThread)({
    id,
    projectId,
    title: `Thread ${id}`,
    modelSelection: { provider: "codex", model: "default-model" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    latestTurn: null,
    createdAt,
    updatedAt: createdAt,
    deletedAt: null,
    messages: [],
    activities: [],
    checkpoints: [],
    session: null,
    ...overrides,
  });
}

export function projectReference(
  projectId: string,
  title = `Dropped ${projectId}`,
): Extract<ChatAttachment, { type: "project" }> {
  return {
    type: "project",
    id: `attachment-${projectId}`,
    name: title,
    mimeType: "application/x-bigbud-project-reference",
    sizeBytes: 0,
    projectId,
    title,
  };
}

export function threadReference(threadId: string): Extract<ChatAttachment, { type: "thread" }> {
  return {
    type: "thread",
    id: `attachment-${threadId}`,
    name: "Referenced thread",
    mimeType: "application/x-bigbud-thread-reference",
    sizeBytes: 0,
    threadId,
    title: "Referenced thread",
  };
}

export const localContext: ProjectLocationContext = {
  currentProjectId: "current-project",
  providerRuntimeExecutionTargetId: "local",
  threadWorkspaceExecutionTargetId: "local",
  isolated: false,
  serverMode: "desktop",
  hostname: "studio.local",
  environment: {},
};

/** An engine over fixed projects and threads that records every hydration request. */
export function makeEngine(input: {
  readonly projects: ReadonlyArray<OrchestrationProject>;
  readonly threads: ReadonlyArray<OrchestrationThread>;
  /** Overrides the created-order ID list (oldest first) per project. */
  readonly threadIds?: Readonly<Record<string, ReadonlyArray<string>>>;
}) {
  const hydrated: Array<{ readonly threadId: string; readonly level: string }> = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const engine = {
    getReadModel: () => Effect.die(new Error("the read model must not be scanned")),
    ensureProjectState: (projectId: ProjectId) =>
      Effect.succeed(input.projects.find((project) => project.id === projectId)),
    listProjectThreadIds: (projectId: ProjectId) =>
      Effect.succeed(
        (
          input.threadIds?.[projectId] ??
          input.threads.filter((thread) => thread.projectId === projectId).map((t) => t.id)
        ).map((id) => ThreadId.make(id)),
      ),
    getThread: (threadId: ThreadId, level: "operational" | "history" = "operational") =>
      Effect.gen(function* () {
        hydrated.push({ threadId, level });
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        yield* Effect.sleep("1 millis");
        inFlight -= 1;
        return input.threads.find((thread) => thread.id === threadId);
      }),
  } as unknown as ProjectContextEngine;
  return { engine, hydrated, maxInFlight: () => maxInFlight };
}
