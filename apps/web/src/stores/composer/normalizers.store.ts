import type { MessageId, ThreadId } from "@bigbud/contracts";
import * as Schema from "effect/Schema";
import { WorktreeBinding } from "@bigbud/contracts/workspace/worktreeBinding.ts";
import {
  type ModelSelection,
  PROVIDER_KINDS,
  type ProviderKind,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  DEFAULT_RUNTIME_MODE,
} from "@bigbud/contracts";
import { ensureInlineTerminalContextPlaceholders } from "../../lib/terminalContext";
import {
  PersistedComposerFileAttachment,
  type DraftThreadEnvMode,
  type LegacyPersistedComposerThreadDraftState,
  type PersistedComposerDraftStoreState,
  type PersistedComposerThreadDraftState,
  type PersistedDraftThreadState,
} from "./types.store";
import {
  legacyMergeModelSelectionIntoProviderModelOptions,
  legacySyncModelSelectionOptions,
  legacyToModelSelectionByProvider,
  normalizeModelSelection,
  normalizeProviderKind,
  normalizeProviderModelOptions,
} from "./normalization.store";
import { DeepMutable } from "effect/Types";
import {
  normalizePersistedAnnotation,
  normalizePersistedAttachment,
  normalizePersistedTerminalContextDraft,
} from "./normalizers.store.persisted";
import { normalizePersistedReadDocuments } from "./readDocuments.store";

export {
  normalizePersistedAnnotation,
  normalizePersistedAttachment,
  normalizePersistedTerminalContextDraft,
};

function isRuntimeMode(value: unknown): value is import("@bigbud/contracts").RuntimeMode {
  return value === "approval-required" || value === "auto-accept-edits" || value === "full-access";
}

export function normalizeModelSelectionByProvider(
  value: unknown,
): Partial<Record<ProviderKind, ModelSelection>> {
  if (!value || typeof value !== "object") {
    return {};
  }

  const candidate = value as Record<string, unknown>;
  const selections: Partial<Record<ProviderKind, ModelSelection>> = {};
  for (const provider of PROVIDER_KINDS) {
    const selection = normalizeModelSelection(candidate[provider], { provider });
    if (selection?.provider === provider) {
      selections[provider] = selection;
    }
  }
  return selections;
}

export function normalizeDraftThreadEnvMode(
  value: unknown,
  fallbackWorktreePath: string | null,
): DraftThreadEnvMode {
  if (value === "local" || value === "worktree") {
    return value;
  }
  return fallbackWorktreePath ? "worktree" : "local";
}

export function normalizePersistedDraftThreads(
  rawDraftThreadsByThreadId: unknown,
  rawProjectDraftThreadIdByProjectId: unknown,
): Pick<
  PersistedComposerDraftStoreState,
  "draftThreadsByThreadId" | "projectDraftThreadIdByProjectId"
> {
  const draftThreadsByThreadId: Record<ThreadId, PersistedDraftThreadState> = {};
  if (rawDraftThreadsByThreadId && typeof rawDraftThreadsByThreadId === "object") {
    for (const [threadId, rawDraftThread] of Object.entries(
      rawDraftThreadsByThreadId as Record<string, unknown>,
    )) {
      if (typeof threadId !== "string" || threadId.length === 0) {
        continue;
      }
      if (!rawDraftThread || typeof rawDraftThread !== "object") {
        continue;
      }
      const candidateDraftThread = rawDraftThread as Record<string, unknown>;
      const projectId = candidateDraftThread.projectId;
      const createdAt = candidateDraftThread.createdAt;
      const branch = candidateDraftThread.branch;
      const worktreePath = candidateDraftThread.worktreePath;
      const normalizedWorktreePath = typeof worktreePath === "string" ? worktreePath : null;
      if (typeof projectId !== "string" || projectId.length === 0) {
        continue;
      }
      draftThreadsByThreadId[threadId as ThreadId] = {
        ...(Schema.is(WorktreeBinding)(candidateDraftThread.worktreeBinding)
          ? { worktreeBinding: candidateDraftThread.worktreeBinding }
          : {}),
        projectId: projectId as import("@bigbud/contracts").ProjectId,
        createdAt:
          typeof createdAt === "string" && createdAt.length > 0
            ? createdAt
            : new Date().toISOString(),
        runtimeMode: isRuntimeMode(candidateDraftThread.runtimeMode)
          ? candidateDraftThread.runtimeMode
          : DEFAULT_RUNTIME_MODE,
        interactionMode:
          candidateDraftThread.interactionMode === "plan" ||
          candidateDraftThread.interactionMode === "default"
            ? candidateDraftThread.interactionMode
            : DEFAULT_PROVIDER_INTERACTION_MODE,
        branch: typeof branch === "string" ? branch : null,
        worktreePath: normalizedWorktreePath,
        envMode: normalizeDraftThreadEnvMode(candidateDraftThread.envMode, normalizedWorktreePath),
      };
    }
  }

  const projectDraftThreadIdByProjectId: Record<import("@bigbud/contracts").ProjectId, ThreadId> =
    {};
  if (
    rawProjectDraftThreadIdByProjectId &&
    typeof rawProjectDraftThreadIdByProjectId === "object"
  ) {
    for (const [projectId, threadId] of Object.entries(
      rawProjectDraftThreadIdByProjectId as Record<string, unknown>,
    )) {
      if (
        typeof projectId === "string" &&
        projectId.length > 0 &&
        typeof threadId === "string" &&
        threadId.length > 0
      ) {
        projectDraftThreadIdByProjectId[projectId as import("@bigbud/contracts").ProjectId] =
          threadId as ThreadId;
        if (!draftThreadsByThreadId[threadId as ThreadId]) {
          draftThreadsByThreadId[threadId as ThreadId] = {
            projectId: projectId as import("@bigbud/contracts").ProjectId,
            createdAt: new Date().toISOString(),
            runtimeMode: DEFAULT_RUNTIME_MODE,
            interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
            branch: null,
            worktreePath: null,
            envMode: "local",
          };
        } else if (draftThreadsByThreadId[threadId as ThreadId]?.projectId !== projectId) {
          draftThreadsByThreadId[threadId as ThreadId] = {
            ...draftThreadsByThreadId[threadId as ThreadId]!,
            projectId: projectId as import("@bigbud/contracts").ProjectId,
          };
        }
      }
    }
  }

  return { draftThreadsByThreadId, projectDraftThreadIdByProjectId };
}

export function normalizePersistedDraftsByThreadId(
  rawDraftMap: unknown,
): PersistedComposerDraftStoreState["draftsByThreadId"] {
  if (!rawDraftMap || typeof rawDraftMap !== "object") {
    return {};
  }

  const nextDraftsByThreadId: DeepMutable<PersistedComposerDraftStoreState["draftsByThreadId"]> =
    {};
  for (const [threadId, draftValue] of Object.entries(rawDraftMap as Record<string, unknown>)) {
    if (typeof threadId !== "string" || threadId.length === 0) {
      continue;
    }
    if (!draftValue || typeof draftValue !== "object") {
      continue;
    }
    const draftCandidate = draftValue as PersistedComposerThreadDraftState;
    const promptCandidate = typeof draftCandidate.prompt === "string" ? draftCandidate.prompt : "";
    const shellMode = draftCandidate.shellMode === true;
    const readDocuments = normalizePersistedReadDocuments(draftCandidate.readDocuments);
    const attachments = Array.isArray(draftCandidate.attachments)
      ? draftCandidate.attachments.flatMap((entry) => {
          const normalized = normalizePersistedAttachment(entry);
          return normalized ? [normalized] : [];
        })
      : [];
    // Only rehydrate metadata-only chips. A malformed host binding must never
    // become a desktop upload sourced from a same-named local path.
    const fileAttachments = Array.isArray(draftCandidate.fileAttachments)
      ? draftCandidate.fileAttachments.filter(
          (entry) =>
            Schema.is(PersistedComposerFileAttachment)(entry) &&
            entry.workspace &&
            entry.attachmentMode === "path-reference" &&
            entry.sizeBytes === 0 &&
            entry.entryKind &&
            !entry.threadId &&
            !entry.projectId &&
            entry.filePath &&
            entry.name &&
            entry.id,
        )
      : [];
    const terminalContexts = Array.isArray(draftCandidate.terminalContexts)
      ? draftCandidate.terminalContexts.flatMap((entry) => {
          const normalized = normalizePersistedTerminalContextDraft(entry);
          return normalized ? [normalized] : [];
        })
      : [];
    const annotations = Array.isArray(draftCandidate.annotations)
      ? draftCandidate.annotations.flatMap((entry) => {
          const normalized = normalizePersistedAnnotation(entry);
          return normalized ? [normalized] : [];
        })
      : [];
    const runtimeMode = isRuntimeMode(draftCandidate.runtimeMode)
      ? draftCandidate.runtimeMode
      : null;
    const interactionMode =
      draftCandidate.interactionMode === "plan" || draftCandidate.interactionMode === "default"
        ? draftCandidate.interactionMode
        : null;
    const bootstrapSourceThreadId =
      typeof draftCandidate.bootstrapSourceThreadId === "string" &&
      draftCandidate.bootstrapSourceThreadId.length > 0
        ? (draftCandidate.bootstrapSourceThreadId as ThreadId)
        : null;
    const replyTarget =
      draftCandidate.replyTarget &&
      typeof draftCandidate.replyTarget === "object" &&
      typeof draftCandidate.replyTarget.messageId === "string" &&
      draftCandidate.replyTarget.messageId.length > 0 &&
      (draftCandidate.replyTarget.role === "user" ||
        draftCandidate.replyTarget.role === "assistant" ||
        draftCandidate.replyTarget.role === "system") &&
      typeof draftCandidate.replyTarget.createdAt === "string" &&
      typeof draftCandidate.replyTarget.excerpt === "string"
        ? {
            messageId: draftCandidate.replyTarget.messageId as MessageId,
            role: draftCandidate.replyTarget.role,
            createdAt: draftCandidate.replyTarget.createdAt,
            excerpt: draftCandidate.replyTarget.excerpt,
          }
        : null;
    const prompt = ensureInlineTerminalContextPlaceholders(
      promptCandidate,
      terminalContexts.length,
    );
    // If the draft already has the v3 shape, use it directly
    const legacyDraftCandidate = draftValue as LegacyPersistedComposerThreadDraftState;
    let modelSelectionByProvider: Partial<
      Record<import("@bigbud/contracts").ProviderKind, ModelSelection>
    > = {};
    let activeProvider: import("@bigbud/contracts").ProviderKind | null = null;

    if (
      draftCandidate.modelSelectionByProvider &&
      typeof draftCandidate.modelSelectionByProvider === "object"
    ) {
      // v3 format
      modelSelectionByProvider = normalizeModelSelectionByProvider(
        draftCandidate.modelSelectionByProvider,
      );
      activeProvider = normalizeProviderKind(draftCandidate.activeProvider);
    } else {
      // v2 or legacy format: migrate
      const normalizedModelOptions =
        normalizeProviderModelOptions(
          legacyDraftCandidate.modelOptions,
          undefined,
          legacyDraftCandidate,
        ) ?? null;
      const normalizedModelSelection = normalizeModelSelection(
        legacyDraftCandidate.modelSelection,
        {
          provider: legacyDraftCandidate.provider,
          model: legacyDraftCandidate.model,
          modelOptions: normalizedModelOptions ?? legacyDraftCandidate.modelOptions,
          legacyCodex: legacyDraftCandidate,
        },
      );
      const mergedModelOptions = legacyMergeModelSelectionIntoProviderModelOptions(
        normalizedModelSelection,
        normalizedModelOptions,
      );
      const modelSelection = legacySyncModelSelectionOptions(
        normalizedModelSelection,
        mergedModelOptions,
      );
      modelSelectionByProvider = legacyToModelSelectionByProvider(
        modelSelection,
        mergedModelOptions,
      );
      activeProvider = modelSelection?.provider ?? null;
    }

    const hasModelData =
      Object.keys(modelSelectionByProvider).length > 0 || activeProvider !== null;
    if (
      promptCandidate.length === 0 &&
      attachments.length === 0 &&
      fileAttachments.length === 0 &&
      readDocuments.length === 0 &&
      annotations.length === 0 &&
      terminalContexts.length === 0 &&
      !hasModelData &&
      !runtimeMode &&
      !interactionMode &&
      draftCandidate.pendingEnvMode !== "local" &&
      draftCandidate.pendingEnvMode !== "worktree" &&
      bootstrapSourceThreadId === null &&
      replyTarget === null
    ) {
      continue;
    }
    nextDraftsByThreadId[threadId as ThreadId] = {
      prompt,
      shellMode,
      attachments,
      ...(fileAttachments.length ? { fileAttachments } : {}),
      ...(readDocuments.length > 0 ? { readDocuments } : {}),
      ...(annotations.length > 0 ? { annotations } : {}),
      ...(terminalContexts.length > 0 ? { terminalContexts } : {}),
      ...(hasModelData ? { modelSelectionByProvider, activeProvider } : {}),
      ...(runtimeMode ? { runtimeMode } : {}),
      ...(interactionMode ? { interactionMode } : {}),
      ...(draftCandidate.pendingEnvMode === "local" || draftCandidate.pendingEnvMode === "worktree"
        ? { pendingEnvMode: draftCandidate.pendingEnvMode }
        : {}),
      ...(bootstrapSourceThreadId !== null ? { bootstrapSourceThreadId } : {}),
      ...(replyTarget !== null ? { replyTarget } : {}),
    };
  }

  return nextDraftsByThreadId;
}
