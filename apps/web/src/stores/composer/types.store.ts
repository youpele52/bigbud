import {
  COMPOSER_DRAFT_LEGACY_STORAGE_KEYS,
  COMPOSER_DRAFT_STORAGE_KEY,
  COMPOSER_DRAFT_STORAGE_VERSION,
  MessageId,
  ModelSelection,
  ProjectId,
  ProviderInteractionMode,
  ProviderKind,
  ProviderModelOptions,
  RuntimeMode,
  ThreadId,
} from "@bigbud/contracts";
import { CodexReasoningEffort } from "@bigbud/contracts/core/model";
import {
  type WorkspaceItemReference,
  WorkspaceReference,
} from "@bigbud/contracts/orchestration/orchestration.attachments.ts";
import * as Schema from "effect/Schema";
import { WorktreeBinding } from "@bigbud/contracts/workspace/worktreeBinding.ts";
import {
  NextTurnWorkspace as NextTurnWorkspaceSchema,
  type NextTurnWorkspace,
} from "@bigbud/contracts/workspace/nextTurnWorkspace.ts";
import { type TerminalContextDraft } from "../../lib/terminalContext";
import {
  type ChatFileAttachment,
  type ChatImageAttachment,
  type ChatMessageReplyTarget,
} from "../../models/types";
import {
  ComposerAnnotationAttachment as ComposerAnnotationAttachmentSchema,
  type ComposerAnnotationAttachment,
} from "./types.annotation.store";
import { PersistedReadDocument } from "./readDocuments.store";
export type { ComposerAnnotationAttachment } from "./types.annotation.store";

export {
  COMPOSER_DRAFT_LEGACY_STORAGE_KEYS,
  COMPOSER_DRAFT_STORAGE_KEY,
  COMPOSER_DRAFT_STORAGE_VERSION,
};
export const DraftThreadEnvModeSchema = Schema.Literals(["local", "worktree"]);
export type DraftThreadEnvMode = typeof DraftThreadEnvModeSchema.Type;

export const PersistedComposerImageAttachment = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  mimeType: Schema.String,
  sizeBytes: Schema.Number,
  dataUrl: Schema.String,
});
export type PersistedComposerImageAttachment = typeof PersistedComposerImageAttachment.Type;

export interface ComposerImageAttachment extends Omit<ChatImageAttachment, "previewUrl"> {
  previewUrl: string;
  file: File;
}

/** In-memory representation of a non-image file attachment. */
export interface ComposerFileAttachment extends ChatFileAttachment {
  workspace?: WorkspaceReference;
  workspaceItem?: WorkspaceItemReference;
  entryKind?: "file" | "directory";
  attachmentMode?: "upload" | "path-reference" | "thread-reference" | "project-reference";
  /** Absolute filesystem path — available on desktop (Electron). On web, this is empty string. */
  filePath: string;
  /** The original File object — used on web fallback (base64 transport). Null on desktop. */
  file: File | null;
  /** A generated URL document retained if a send fails after the user starts another draft. */
  readDocumentText?: string;
  threadId?: ThreadId;
  threadTitle?: string;
  watchForCompletion?: boolean;
  /** A dropped project: identity only, the server resolves its host, path and threads. */
  projectId?: ProjectId;
}

export interface RemovedComposerThreadReferenceFiles {
  draftThreadId: ThreadId;
  files: ComposerFileAttachment[];
}

export const PersistedComposerFileAttachment = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  mimeType: Schema.String,
  sizeBytes: Schema.Number,
  filePath: Schema.String,
  workspace: Schema.optional(WorkspaceReference),
  entryKind: Schema.optional(Schema.Literals(["file", "directory"])),
  attachmentMode: Schema.optional(
    Schema.Literals(["upload", "path-reference", "thread-reference", "project-reference"]),
  ),
  threadId: Schema.optional(ThreadId),
  projectId: Schema.optional(ProjectId),
  threadTitle: Schema.optional(Schema.String),
  watchForCompletion: Schema.optional(Schema.Boolean),
});

export const PersistedTerminalContextDraft = Schema.Struct({
  id: Schema.String,
  threadId: ThreadId,
  createdAt: Schema.String,
  terminalId: Schema.String,
  terminalLabel: Schema.String,
  lineStart: Schema.Number,
  lineEnd: Schema.Number,
});
export type PersistedTerminalContextDraft = typeof PersistedTerminalContextDraft.Type;

export type PersistedComposerFileAttachment = typeof PersistedComposerFileAttachment.Type;

export const PersistedComposerThreadDraftState = Schema.Struct({
  pendingEnvMode: Schema.optionalKey(DraftThreadEnvModeSchema),
  prompt: Schema.String,
  shellMode: Schema.optionalKey(Schema.Boolean),
  attachments: Schema.Array(PersistedComposerImageAttachment),
  fileAttachments: Schema.optionalKey(Schema.Array(PersistedComposerFileAttachment)),
  readDocuments: Schema.optionalKey(Schema.Array(PersistedReadDocument)),
  annotations: Schema.optionalKey(Schema.Array(ComposerAnnotationAttachmentSchema)),
  terminalContexts: Schema.optionalKey(Schema.Array(PersistedTerminalContextDraft)),
  modelSelectionByProvider: Schema.optionalKey(
    Schema.Record(ProviderKind, Schema.optionalKey(ModelSelection)),
  ),
  activeProvider: Schema.optionalKey(Schema.NullOr(ProviderKind)),
  runtimeMode: Schema.optionalKey(RuntimeMode),
  interactionMode: Schema.optionalKey(ProviderInteractionMode),
  bootstrapSourceThreadId: Schema.optionalKey(Schema.NullOr(ThreadId)),
  replyTarget: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        messageId: MessageId,
        role: Schema.Literals(["user", "assistant", "system"]),
        createdAt: Schema.String,
        excerpt: Schema.String,
      }),
    ),
  ),
});
export type PersistedComposerThreadDraftState = typeof PersistedComposerThreadDraftState.Type;

export const LegacyCodexFields = Schema.Struct({
  effort: Schema.optionalKey(CodexReasoningEffort),
  codexFastMode: Schema.optionalKey(Schema.Boolean),
  serviceTier: Schema.optionalKey(Schema.String),
});
export type LegacyCodexFields = typeof LegacyCodexFields.Type;

export const LegacyThreadModelFields = Schema.Struct({
  provider: Schema.optionalKey(ProviderKind),
  model: Schema.optionalKey(Schema.String),
  modelOptions: Schema.optionalKey(Schema.NullOr(ProviderModelOptions)),
});
export type LegacyThreadModelFields = typeof LegacyThreadModelFields.Type;

export type LegacyV2ThreadDraftFields = {
  modelSelection?: ModelSelection | null;
  modelOptions?: ProviderModelOptions | null;
};

export type LegacyPersistedComposerThreadDraftState = PersistedComposerThreadDraftState &
  LegacyCodexFields &
  LegacyThreadModelFields &
  LegacyV2ThreadDraftFields;

export const LegacyStickyModelFields = Schema.Struct({
  stickyProvider: Schema.optionalKey(ProviderKind),
  stickyModel: Schema.optionalKey(Schema.String),
  stickyModelOptions: Schema.optionalKey(Schema.NullOr(ProviderModelOptions)),
});
export type LegacyStickyModelFields = typeof LegacyStickyModelFields.Type;

export type LegacyV2StoreFields = {
  stickyModelSelection?: ModelSelection | null;
  stickyModelOptions?: ProviderModelOptions | null;
};

export type LegacyPersistedComposerDraftStoreState = PersistedComposerDraftStoreState &
  LegacyStickyModelFields &
  LegacyV2StoreFields;

export const PersistedDraftThreadState = Schema.Struct({
  projectId: ProjectId,
  createdAt: Schema.String,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
  branch: Schema.NullOr(Schema.String),
  worktreePath: Schema.NullOr(Schema.String),
  worktreeBinding: Schema.optional(WorktreeBinding),
  envMode: DraftThreadEnvModeSchema,
});
export type PersistedDraftThreadState = typeof PersistedDraftThreadState.Type;

export const PersistedComposerDraftStoreState = Schema.Struct({
  draftsByThreadId: Schema.Record(ThreadId, PersistedComposerThreadDraftState),
  draftThreadsByThreadId: Schema.Record(ThreadId, PersistedDraftThreadState),
  projectDraftThreadIdByProjectId: Schema.Record(ProjectId, ThreadId),
  nextTurnWorkspaceByThreadId: Schema.optionalKey(Schema.Record(ThreadId, NextTurnWorkspaceSchema)),
  stickyModelSelectionByProvider: Schema.optionalKey(
    Schema.Record(ProviderKind, Schema.optionalKey(ModelSelection)),
  ),
  stickyActiveProvider: Schema.optionalKey(Schema.NullOr(ProviderKind)),
});
export type PersistedComposerDraftStoreState = typeof PersistedComposerDraftStoreState.Type;

export const PersistedComposerDraftStoreStorage = Schema.Struct({
  version: Schema.Number,
  state: PersistedComposerDraftStoreState,
});

export interface ComposerThreadDraftState {
  pendingEnvMode?: DraftThreadEnvMode;
  prompt: string;
  shellMode: boolean;
  images: ComposerImageAttachment[];
  files: ComposerFileAttachment[];
  annotations: ComposerAnnotationAttachment[];
  nonPersistedImageIds: string[];
  persistedAttachments: PersistedComposerImageAttachment[];
  persistedFileAttachments: PersistedComposerFileAttachment[];
  terminalContexts: TerminalContextDraft[];
  modelSelectionByProvider: Partial<Record<ProviderKind, ModelSelection>>;
  activeProvider: ProviderKind | null;
  runtimeMode: RuntimeMode | null;
  interactionMode: ProviderInteractionMode | null;
  bootstrapSourceThreadId: ThreadId | null;
  replyTarget: ChatMessageReplyTarget | null;
}

export interface DraftThreadState {
  worktreeBinding?: WorktreeBinding | undefined;
  projectId: ProjectId;
  createdAt: string;
  runtimeMode: RuntimeMode;
  interactionMode: ProviderInteractionMode;
  branch: string | null;
  worktreePath: string | null;
  envMode: DraftThreadEnvMode;
}

export interface ProjectDraftThread extends DraftThreadState {
  threadId: ThreadId;
}

export interface ComposerDraftStoreState {
  draftsByThreadId: Record<ThreadId, ComposerThreadDraftState>;
  nextTurnWorkspaceByThreadId: Partial<Record<ThreadId, NextTurnWorkspace>>;
  setNextTurnWorkspace: (threadId: ThreadId, workspace: NextTurnWorkspace | null) => void;
  draftThreadsByThreadId: Record<ThreadId, DraftThreadState>;
  projectDraftThreadIdByProjectId: Record<ProjectId, ThreadId>;
  stickyModelSelectionByProvider: Partial<Record<ProviderKind, ModelSelection>>;
  stickyActiveProvider: ProviderKind | null;
  getDraftThreadByProjectId: (projectId: ProjectId) => ProjectDraftThread | null;
  getDraftThread: (threadId: ThreadId) => DraftThreadState | null;
  setProjectDraftThreadId: (
    projectId: ProjectId,
    threadId: ThreadId,
    options?: {
      branch?: string | null;
      worktreePath?: string | null;
      createdAt?: string;
      envMode?: DraftThreadEnvMode;
      runtimeMode?: RuntimeMode;
      interactionMode?: ProviderInteractionMode;
    },
  ) => void;
  setDraftThreadContext: (
    threadId: ThreadId,
    options: {
      branch?: string | null;
      worktreePath?: string | null;
      worktreeBinding?: WorktreeBinding;
      projectId?: ProjectId;
      createdAt?: string;
      envMode?: DraftThreadEnvMode;
      runtimeMode?: RuntimeMode;
      interactionMode?: ProviderInteractionMode;
    },
  ) => void;
  clearProjectDraftThreadId: (projectId: ProjectId) => void;
  clearProjectDraftThreadById: (projectId: ProjectId, threadId: ThreadId) => void;
  reconcileCanonicalThread: (threadId: ThreadId) => void;
  replaceCollidingDraftThread: (input: {
    threadId: ThreadId;
    nextThreadId: ThreadId;
    projectId: ProjectId;
    createdAt: string;
  }) => void;
  clearDraftThread: (threadId: ThreadId) => void;
  setStickyModelSelection: (modelSelection: ModelSelection | null | undefined) => void;
  setPrompt: (threadId: ThreadId, prompt: string) => void;
  appendPrompt: (threadId: ThreadId, prompt: string) => void;
  setShellMode: (threadId: ThreadId, shellMode: boolean) => void;
  setTerminalContexts: (threadId: ThreadId, contexts: TerminalContextDraft[]) => void;
  setModelSelection: (
    threadId: ThreadId,
    modelSelection: ModelSelection | null | undefined,
  ) => void;
  setModelOptions: (
    threadId: ThreadId,
    modelOptions: ProviderModelOptions | null | undefined,
  ) => void;
  applyStickyState: (threadId: ThreadId) => void;
  setProviderModelOptions: (
    threadId: ThreadId,
    provider: ProviderKind,
    nextProviderOptions: ProviderModelOptions[ProviderKind] | null | undefined,
    options?: {
      persistSticky?: boolean;
    },
  ) => void;
  setRuntimeMode: (threadId: ThreadId, runtimeMode: RuntimeMode | null | undefined) => void;
  setInteractionMode: (
    threadId: ThreadId,
    interactionMode: ProviderInteractionMode | null | undefined,
  ) => void;
  addImage: (threadId: ThreadId, image: ComposerImageAttachment) => void;
  addImages: (threadId: ThreadId, images: ComposerImageAttachment[]) => void;
  removeImage: (threadId: ThreadId, imageId: string) => void;
  addFile: (threadId: ThreadId, file: ComposerFileAttachment) => void;
  addFiles: (threadId: ThreadId, files: ComposerFileAttachment[]) => void;
  removeFile: (threadId: ThreadId, fileId: string) => void;
  removeThreadReferenceFiles: (
    referencedThreadId: ThreadId,
  ) => RemovedComposerThreadReferenceFiles[];
  setFileWatchForCompletion: (
    threadId: ThreadId,
    fileId: string,
    watchForCompletion: boolean,
  ) => void;
  addAnnotation: (threadId: ThreadId, annotation: ComposerAnnotationAttachment) => void;
  addAnnotations: (threadId: ThreadId, annotations: ComposerAnnotationAttachment[]) => void;
  removeAnnotation: (threadId: ThreadId, annotationId: string) => void;
  insertTerminalContext: (
    threadId: ThreadId,
    prompt: string,
    context: TerminalContextDraft,
    index: number,
  ) => boolean;
  addTerminalContext: (threadId: ThreadId, context: TerminalContextDraft) => void;
  addTerminalContexts: (threadId: ThreadId, contexts: TerminalContextDraft[]) => void;
  removeTerminalContext: (threadId: ThreadId, contextId: string) => void;
  clearTerminalContexts: (threadId: ThreadId) => void;
  clearPersistedAttachments: (threadId: ThreadId) => void;
  syncPersistedAttachments: (
    threadId: ThreadId,
    attachments: PersistedComposerImageAttachment[],
  ) => void;
  clearComposerContent: (threadId: ThreadId) => void;
  setBootstrapSourceThreadId: (
    threadId: ThreadId,
    sourceThreadId: ThreadId | null | undefined,
  ) => void;
  setReplyTarget: (
    threadId: ThreadId,
    replyTarget: ChatMessageReplyTarget | null | undefined,
  ) => void;
}

export interface EffectiveComposerModelState {
  selectedModel: string;
  modelOptions: ProviderModelOptions | null;
}

/** Frozen sentinel — use as the default for threads with no draft. */
export const EMPTY_THREAD_DRAFT = Object.freeze<ComposerThreadDraftState>({
  prompt: "",
  shellMode: false,
  images: Object.freeze([]) as unknown as ComposerImageAttachment[],
  files: Object.freeze([]) as unknown as ComposerFileAttachment[],
  annotations: Object.freeze([]) as unknown as ComposerAnnotationAttachment[],
  nonPersistedImageIds: Object.freeze([]) as unknown as string[],
  persistedAttachments: Object.freeze([]) as unknown as PersistedComposerImageAttachment[],
  persistedFileAttachments: Object.freeze([]) as unknown as PersistedComposerFileAttachment[],
  terminalContexts: Object.freeze([]) as unknown as TerminalContextDraft[],
  modelSelectionByProvider: Object.freeze({}) as Partial<Record<ProviderKind, ModelSelection>>,
  activeProvider: null,
  runtimeMode: null,
  interactionMode: null,
  bootstrapSourceThreadId: null,
  replyTarget: null,
});

export const EMPTY_PERSISTED_DRAFT_STORE_STATE = Object.freeze<PersistedComposerDraftStoreState>({
  draftsByThreadId: {},
  draftThreadsByThreadId: {},
  projectDraftThreadIdByProjectId: {},
  nextTurnWorkspaceByThreadId: {},
  stickyModelSelectionByProvider: {},
  stickyActiveProvider: null,
});
