import { Schema } from "effect";
import {
  LOCAL_EXECUTION_TARGET_ID,
  ProviderKind,
  type OrchestrationCheckpointSummary,
  type OrchestrationMessage,
  type OrchestrationProposedPlan,
  type OrchestrationReadModel,
  type OrchestrationSession,
  type OrchestrationSessionStatus,
  type OrchestrationThread,
  ProjectId,
  ThreadId,
} from "@bigbud/contracts";
import { resolveModelSlugForProvider } from "@bigbud/shared/model";
import {
  derivePendingApprovals,
  derivePendingUserInputs,
  findLatestProposedPlan,
  hasActionableProposedPlan,
} from "../../logic/session";
import { attachmentPreviewRoutePath, toAttachmentPreviewUrl } from "../../lib/attachmentPreview";
import {
  type ChatMessage,
  type Project,
  type SidebarThreadSummary,
  type Thread,
} from "../../models/types";
import { sanitizeThreadErrorMessage } from "../../rpc/transportError";
import { capProviderAgents } from "./events.store.providerAgents";

export { attachmentPreviewRoutePath, toAttachmentPreviewUrl };

// ── Normalization helpers ─────────────────────────────────────────────

/** Resolves model slug to canonical form while preserving the selection object shape. */
export function normalizeModelSlug<T extends { provider: string; model: string }>(selection: T): T {
  return {
    ...selection,
    model: Schema.is(ProviderKind)(selection.provider)
      ? resolveModelSlugForProvider(selection.provider, selection.model)
      : selection.model,
  };
}

export function mapProjectScripts(
  scripts: ReadonlyArray<Project["scripts"][number]>,
): Project["scripts"] {
  return scripts.map((script) => ({ ...script }));
}

export function toLegacySessionStatus(
  status: OrchestrationSessionStatus,
): "connecting" | "ready" | "running" | "error" | "closed" {
  switch (status) {
    case "starting":
      return "connecting";
    case "running":
      return "running";
    case "error":
      return "error";
    case "ready":
    case "interrupted":
      return "ready";
    case "idle":
    case "stopped":
      return "closed";
  }
}

export function toLegacyProvider(providerName: string | null): ProviderKind | "unknown" {
  return Schema.is(ProviderKind)(providerName) ? providerName : "unknown";
}

// ── Domain object mappers ─────────────────────────────────────────────

export function mapSession(session: OrchestrationSession): NonNullable<Thread["session"]> {
  return {
    provider: toLegacyProvider(session.providerName),
    status: toLegacySessionStatus(session.status),
    orchestrationStatus: session.status,
    retainedFamily: session.retainedFamily,
    activeTurnId: session.activeTurnId ?? undefined,
    sessionEpoch: session.sessionEpoch,
    createdAt: session.updatedAt,
    updatedAt: session.updatedAt,
    ...(session.reason ? { reason: session.reason } : {}),
    ...(session.lastError ? { lastError: session.lastError } : {}),
  };
}

export function mapMessage(
  message: OrchestrationMessage & {
    readonly textTruncated?: boolean | undefined;
    readonly textLength?: number | undefined;
  },
): ChatMessage {
  const attachments = message.attachments?.map((attachment) => {
    if (attachment.type === "thread") {
      return {
        type: "thread" as const,
        id: attachment.id,
        name: attachment.name,
        mimeType: attachment.mimeType,
        sizeBytes: attachment.sizeBytes,
        threadId: ThreadId.make(attachment.threadId),
        title: attachment.title,
        ...(attachment.watchForCompletion ? { watchForCompletion: true } : {}),
      };
    }
    if (attachment.type === "project") {
      return {
        type: "project" as const,
        id: attachment.id,
        name: attachment.name,
        mimeType: attachment.mimeType,
        sizeBytes: attachment.sizeBytes,
        projectId: ProjectId.make(attachment.projectId),
        title: attachment.title,
      };
    }
    if (attachment.type === "path") {
      return {
        type: "path" as const,
        id: attachment.id,
        name: attachment.name,
        mimeType: attachment.mimeType,
        sizeBytes: attachment.sizeBytes,
        path: attachment.path,
        entryKind: attachment.entryKind,
        ...(attachment.workspace ? { workspace: attachment.workspace } : {}),
        ...(attachment.workspaceItem ? { workspaceItem: attachment.workspaceItem } : {}),
      };
    }
    if (attachment.type === "file") {
      return {
        type: "file" as const,
        id: attachment.id,
        name: attachment.name,
        mimeType: attachment.mimeType,
        sizeBytes: attachment.sizeBytes,
        ...(attachment.sourcePath !== undefined ? { sourcePath: attachment.sourcePath } : {}),
        ...(attachment.workspaceItem ? { workspaceItem: attachment.workspaceItem } : {}),
      };
    }
    return {
      type: "image" as const,
      id: attachment.id,
      name: attachment.name,
      mimeType: attachment.mimeType,
      sizeBytes: attachment.sizeBytes,
      previewUrl: toAttachmentPreviewUrl(attachmentPreviewRoutePath(attachment.id)),
    };
  });

  return {
    id: message.id,
    role: message.role,
    text: message.text,
    ...(message.replyTo !== undefined ? { replyTo: message.replyTo } : {}),
    ...(message.originSegments !== undefined ? { originSegments: message.originSegments } : {}),
    turnId: message.turnId,
    createdAt: message.createdAt,
    streaming: message.streaming,
    ...(message.streaming ? {} : { completedAt: message.updatedAt }),
    ...(attachments && attachments.length > 0 ? { attachments } : {}),
    ...(message.textTruncated === true && message.textLength !== undefined
      ? { textTruncated: true, textLength: message.textLength }
      : {}),
  };
}

export function mapProposedPlan(
  proposedPlan: OrchestrationProposedPlan,
): Thread["proposedPlans"][number] {
  return {
    id: proposedPlan.id,
    turnId: proposedPlan.turnId,
    planMarkdown: proposedPlan.planMarkdown,
    implementedAt: proposedPlan.implementedAt,
    implementationThreadId: proposedPlan.implementationThreadId,
    createdAt: proposedPlan.createdAt,
    updatedAt: proposedPlan.updatedAt,
  };
}

export function mapTurnDiffSummary(
  checkpoint: OrchestrationCheckpointSummary,
): Thread["turnDiffSummaries"][number] {
  return {
    turnId: checkpoint.turnId,
    completedAt: checkpoint.completedAt,
    status: checkpoint.status,
    assistantMessageId: checkpoint.assistantMessageId ?? undefined,
    checkpointTurnCount: checkpoint.checkpointTurnCount,
    checkpointRef: checkpoint.checkpointRef,
    files: checkpoint.files.map((file) => ({ ...file })),
  };
}

export function mapThread(thread: OrchestrationThread): Thread {
  const session = thread.session ? mapSession(thread.session) : null;
  const unknownProviderError =
    thread.session !== null && session?.provider === "unknown"
      ? "Thread is bound to an unknown provider and cannot route turns."
      : null;

  return {
    id: thread.id,
    codexThreadId: null,
    projectId: thread.projectId,
    providerRuntimeExecutionTargetId:
      thread.providerRuntimeExecutionTargetId ??
      thread.executionTargetId ??
      LOCAL_EXECUTION_TARGET_ID,
    workspaceExecutionTargetId:
      thread.workspaceExecutionTargetId ?? thread.executionTargetId ?? LOCAL_EXECUTION_TARGET_ID,
    executionTargetId: thread.executionTargetId ?? LOCAL_EXECUTION_TARGET_ID,
    ...(thread.parentThread ? { parentThread: thread.parentThread } : {}),
    ...(thread.forkOrigin ? { forkOrigin: thread.forkOrigin } : {}),
    title: thread.title,
    purpose: thread.purpose ?? "standard",
    elevatorSummary: thread.elevatorSummary,
    elevatorSummaryMessageCount: thread.elevatorSummaryMessageCount,
    modelSelection: normalizeModelSlug(thread.modelSelection),
    runtimeMode: thread.runtimeMode,
    interactionMode: thread.interactionMode,
    providerModeSelection: thread.providerModeSelection ?? null,
    pendingSelection: thread.pendingSelection ?? null,
    ...(thread.accessFollowsParent !== undefined
      ? { accessFollowsParent: thread.accessFollowsParent }
      : {}),
    session,
    messages: thread.messages.map(mapMessage),
    proposedPlans: thread.proposedPlans.map(mapProposedPlan),
    providerAgents: capProviderAgents(
      (thread.tasks ?? []).filter((task) => task.kind === "providerSubagent"),
    ),
    delegatedChildren: [],
    queuedPrompts: [...(thread.queuedPrompts ?? [])],
    pendingTurnControlOperation: thread.pendingTurnControlOperation ?? null,
    queueHold: thread.queueHold ?? false,
    error: unknownProviderError ?? sanitizeThreadErrorMessage(thread.session?.lastError),
    createdAt: thread.createdAt,
    archivedAt: thread.archivedAt,
    pinnedAt: thread.pinnedAt ?? null,
    deletingAt: thread.deletingAt ?? null,
    updatedAt: thread.updatedAt,
    latestTurn: thread.latestTurn,
    recovery: thread.recovery ?? null,
    ...(thread.organization ? { organization: thread.organization } : {}),
    pendingSourceProposedPlan: thread.latestTurn?.sourceProposedPlan,
    branch: thread.branch,
    worktreePath: thread.worktreePath,
    turnDiffSummaries: thread.checkpoints.map(mapTurnDiffSummary),
    activities: thread.activities.map((activity) => ({ ...activity })),
    ...((thread.watchingThreads?.length ?? 0) > 0
      ? { watchingThreads: thread.watchingThreads!.map((watch) => Object.assign({}, watch)) }
      : {}),
  };
}

export function mapProject(project: OrchestrationReadModel["projects"][number]): Project {
  return {
    id: project.id,
    name: project.title,
    providerRuntimeExecutionTargetId:
      project.providerRuntimeExecutionTargetId ??
      project.executionTargetId ??
      LOCAL_EXECUTION_TARGET_ID,
    workspaceExecutionTargetId:
      project.workspaceExecutionTargetId ?? project.executionTargetId ?? LOCAL_EXECUTION_TARGET_ID,
    executionTargetId: project.executionTargetId ?? LOCAL_EXECUTION_TARGET_ID,
    cwd: project.workspaceRoot,
    workspaceKind: project.workspaceKind ?? "external",
    previousWorkspaceRoot: project.previousWorkspaceRoot ?? null,
    defaultModelSelection: project.defaultModelSelection
      ? normalizeModelSlug(project.defaultModelSelection)
      : null,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
    deletingAt: project.deletingAt,
    scripts: mapProjectScripts(project.scripts),
  };
}

// ── Sidebar summary helpers ───────────────────────────────────────────

function getLatestUserMessageAt(
  messages: ReadonlyArray<Thread["messages"][number]>,
): string | null {
  let latestUserMessageAt: string | null = null;

  for (const message of messages) {
    if (message.role !== "user") {
      continue;
    }
    if (latestUserMessageAt === null || message.createdAt > latestUserMessageAt) {
      latestUserMessageAt = message.createdAt;
    }
  }

  return latestUserMessageAt;
}

export function buildSidebarThreadSummary(thread: Thread): SidebarThreadSummary {
  return {
    id: thread.id,
    projectId: thread.projectId,
    providerRuntimeExecutionTargetId:
      thread.providerRuntimeExecutionTargetId ??
      thread.executionTargetId ??
      LOCAL_EXECUTION_TARGET_ID,
    workspaceExecutionTargetId:
      thread.workspaceExecutionTargetId ?? thread.executionTargetId ?? LOCAL_EXECUTION_TARGET_ID,
    executionTargetId: thread.executionTargetId ?? LOCAL_EXECUTION_TARGET_ID,
    ...(thread.parentThread ? { parentThread: thread.parentThread } : {}),
    title: thread.title,
    elevatorSummary: thread.elevatorSummary ?? null,
    elevatorSummaryMessageCount: thread.elevatorSummaryMessageCount ?? 0,
    interactionMode: thread.interactionMode,
    session: thread.session,
    createdAt: thread.createdAt,
    archivedAt: thread.archivedAt,
    pinnedAt: thread.pinnedAt ?? null,
    deletingAt: thread.deletingAt ?? null,
    updatedAt: thread.updatedAt,
    latestTurn: thread.latestTurn,
    branch: thread.branch,
    worktreePath: thread.worktreePath,
    latestUserMessageAt: getLatestUserMessageAt(thread.messages),
    recoveryStatus: thread.recovery?.status ?? null,
    ...(thread.organization ? { organization: thread.organization } : {}),
    hasPendingApprovals: derivePendingApprovals(thread.activities).length > 0,
    hasPendingUserInput: derivePendingUserInputs(thread.activities).length > 0,
    hasActionableProposedPlan: hasActionableProposedPlan(
      findLatestProposedPlan(thread.proposedPlans, thread.latestTurn?.turnId ?? null),
    ),
    ...(thread.providerAgents ? { providerAgents: thread.providerAgents } : {}),
  };
}

export function sidebarThreadSummariesEqual(
  left: SidebarThreadSummary | undefined,
  right: SidebarThreadSummary,
): boolean {
  return (
    left !== undefined &&
    left.id === right.id &&
    left.projectId === right.projectId &&
    left.providerRuntimeExecutionTargetId === right.providerRuntimeExecutionTargetId &&
    left.workspaceExecutionTargetId === right.workspaceExecutionTargetId &&
    left.executionTargetId === right.executionTargetId &&
    left.title === right.title &&
    left.elevatorSummary === right.elevatorSummary &&
    left.elevatorSummaryMessageCount === right.elevatorSummaryMessageCount &&
    left.interactionMode === right.interactionMode &&
    left.session === right.session &&
    left.createdAt === right.createdAt &&
    left.archivedAt === right.archivedAt &&
    left.pinnedAt === right.pinnedAt &&
    left.updatedAt === right.updatedAt &&
    left.latestTurn === right.latestTurn &&
    left.branch === right.branch &&
    left.worktreePath === right.worktreePath &&
    left.latestUserMessageAt === right.latestUserMessageAt &&
    (left.latestTerminalActivityAt ?? null) === (right.latestTerminalActivityAt ?? null) &&
    left.terminalFinished === right.terminalFinished &&
    left.hasPendingApprovals === right.hasPendingApprovals &&
    left.hasPendingUserInput === right.hasPendingUserInput &&
    left.hasActionableProposedPlan === right.hasActionableProposedPlan &&
    (left.recoveryStatus ?? null) === (right.recoveryStatus ?? null) &&
    left.organization === right.organization
  );
}
