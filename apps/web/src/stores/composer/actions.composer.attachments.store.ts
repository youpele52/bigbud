import { ThreadId } from "@bigbud/contracts";
import type { StoreApi } from "zustand";
import {
  composerImageDedupKey,
  createEmptyThreadDraft,
  revokeObjectPreviewUrl,
  shouldRemoveDraft,
} from "./normalization.store";
import { verifyPersistedAttachments } from "./persistence.store";
import {
  type ComposerDraftStoreState,
  type ComposerFileAttachment,
  type ComposerImageAttachment,
  type ComposerThreadDraftState,
  type PersistedComposerImageAttachment,
  type RemovedComposerThreadReferenceFiles,
} from "./types.store";
import { isBrowserAnnotationAttachment } from "./types.annotation.store";

function pathKey(file: ComposerFileAttachment) {
  return JSON.stringify([file.workspace?.hostId, file.workspace?.destinationId, file.filePath]);
}

/** A dropped project is attached once per draft, keyed by its project ID. */
function projectReferenceKey(file: ComposerFileAttachment): string[] {
  return file.attachmentMode === "project-reference" && file.projectId ? [file.projectId] : [];
}

type SetFn = StoreApi<ComposerDraftStoreState>["setState"];
type GetFn = StoreApi<ComposerDraftStoreState>["getState"];

export function createComposerAttachmentActions(
  set: SetFn,
  get: GetFn,
  composerDebouncedStorageFlush: () => void,
) {
  return {
    addImage: (threadId: ThreadId, image: ComposerImageAttachment) => {
      if (threadId.length === 0) {
        return;
      }
      get().addImages(threadId, [image]);
    },
    addImages: (threadId: ThreadId, images: ComposerImageAttachment[]) => {
      if (threadId.length === 0 || images.length === 0) {
        return;
      }
      set((state) => {
        const existing = state.draftsByThreadId[threadId] ?? createEmptyThreadDraft();
        const existingIds = new Set(existing.images.map((image) => image.id));
        const existingDedupKeys = new Set(
          existing.images.map((image) => composerImageDedupKey(image)),
        );
        const acceptedPreviewUrls = new Set(existing.images.map((image) => image.previewUrl));
        const dedupedIncoming: ComposerImageAttachment[] = [];
        for (const image of images) {
          const dedupKey = composerImageDedupKey(image);
          if (existingIds.has(image.id) || existingDedupKeys.has(dedupKey)) {
            if (!acceptedPreviewUrls.has(image.previewUrl)) {
              revokeObjectPreviewUrl(image.previewUrl);
            }
            continue;
          }
          dedupedIncoming.push(image);
          existingIds.add(image.id);
          existingDedupKeys.add(dedupKey);
          acceptedPreviewUrls.add(image.previewUrl);
        }
        if (dedupedIncoming.length === 0) {
          return state;
        }
        return {
          draftsByThreadId: {
            ...state.draftsByThreadId,
            [threadId]: {
              ...existing,
              images: [...existing.images, ...dedupedIncoming],
            },
          },
        };
      });
    },
    removeImage: (threadId: ThreadId, imageId: string) => {
      if (threadId.length === 0) {
        return;
      }
      const existing = get().draftsByThreadId[threadId];
      if (!existing) {
        return;
      }
      const removedImage = existing.images.find((image) => image.id === imageId);
      if (removedImage) {
        revokeObjectPreviewUrl(removedImage.previewUrl);
      }
      set((state) => {
        const current = state.draftsByThreadId[threadId];
        if (!current) {
          return state;
        }
        const nextDraft: ComposerThreadDraftState = {
          ...current,
          images: current.images.filter((image) => image.id !== imageId),
          annotations: current.annotations.filter(
            (annotation) =>
              !isBrowserAnnotationAttachment(annotation) || annotation.imageId !== imageId,
          ),
          nonPersistedImageIds: current.nonPersistedImageIds.filter((id) => id !== imageId),
          persistedAttachments: current.persistedAttachments.filter(
            (attachment) => attachment.id !== imageId,
          ),
        };
        const nextDraftsByThreadId = { ...state.draftsByThreadId };
        if (shouldRemoveDraft(nextDraft)) {
          delete nextDraftsByThreadId[threadId];
        } else {
          nextDraftsByThreadId[threadId] = nextDraft;
        }
        return { draftsByThreadId: nextDraftsByThreadId };
      });
    },
    addFile: (threadId: ThreadId, file: ComposerFileAttachment) => {
      if (threadId.length === 0) {
        return;
      }
      get().addFiles(threadId, [file]);
    },
    addFiles: (threadId: ThreadId, files: ComposerFileAttachment[]) => {
      if (threadId.length === 0 || files.length === 0) {
        return;
      }
      set((state) => {
        const existing = state.draftsByThreadId[threadId] ?? createEmptyThreadDraft();
        const existingIds = new Set(existing.files.map((file) => file.id));
        const existingPaths = new Set(existing.files.map(pathKey));
        const existingThreadIds = new Set(
          existing.files
            .filter((file) => file.attachmentMode === "thread-reference" && file.threadId)
            .map((file) => file.threadId!),
        );
        const existingProjectIds = new Set(existing.files.flatMap(projectReferenceKey));
        const deduped: ComposerFileAttachment[] = [];
        for (const file of files) {
          if (existingIds.has(file.id)) continue;
          if (
            file.attachmentMode === "thread-reference" &&
            file.threadId &&
            existingThreadIds.has(file.threadId)
          ) {
            continue;
          }
          const [projectId] = projectReferenceKey(file);
          if (projectId && existingProjectIds.has(projectId)) continue;
          if (file.filePath && existingPaths.has(pathKey(file))) continue;
          deduped.push(file);
          existingIds.add(file.id);
          if (file.filePath) {
            existingPaths.add(pathKey(file));
          }
          if (file.attachmentMode === "thread-reference" && file.threadId) {
            existingThreadIds.add(file.threadId);
          }
          if (projectId) existingProjectIds.add(projectId);
        }
        if (deduped.length === 0) return state;
        const persistedFileAttachments = [
          ...existing.persistedFileAttachments,
          ...deduped.flatMap(
            ({ id, name, mimeType, sizeBytes, filePath, entryKind, attachmentMode, workspace }) =>
              attachmentMode === "path-reference" && workspace
                ? [
                    {
                      id,
                      name,
                      mimeType,
                      sizeBytes,
                      filePath,
                      entryKind,
                      attachmentMode,
                      workspace,
                    },
                  ]
                : [],
          ),
        ];
        return {
          draftsByThreadId: {
            ...state.draftsByThreadId,
            [threadId]: {
              ...existing,
              files: [...existing.files, ...deduped],
              persistedFileAttachments,
            },
          },
        };
      });
    },
    removeFile: (threadId: ThreadId, fileId: string) => {
      if (threadId.length === 0) {
        return;
      }
      set((state) => {
        const current = state.draftsByThreadId[threadId];
        if (!current) return state;
        const nextDraft: ComposerThreadDraftState = {
          ...current,
          files: current.files.filter((file) => file.id !== fileId),
          persistedFileAttachments: current.persistedFileAttachments.filter(
            (file) => file.id !== fileId,
          ),
        };
        const nextDraftsByThreadId = { ...state.draftsByThreadId };
        if (shouldRemoveDraft(nextDraft)) {
          delete nextDraftsByThreadId[threadId];
        } else {
          nextDraftsByThreadId[threadId] = nextDraft;
        }
        return { draftsByThreadId: nextDraftsByThreadId };
      });
    },
    removeThreadReferenceFiles: (referencedThreadId: ThreadId) => {
      const removedReferences: RemovedComposerThreadReferenceFiles[] = [];
      set((state) => {
        const nextDraftsByThreadId = { ...state.draftsByThreadId };
        for (const [threadId, draft] of Object.entries(state.draftsByThreadId)) {
          const removedFiles = draft.files.filter(
            (file) =>
              file.attachmentMode === "thread-reference" && file.threadId === referencedThreadId,
          );
          if (removedFiles.length === 0) {
            continue;
          }
          removedReferences.push({
            draftThreadId: ThreadId.make(threadId),
            files: removedFiles,
          });
          const removedFileIds = new Set(removedFiles.map((file) => file.id));
          const nextDraft: ComposerThreadDraftState = {
            ...draft,
            files: draft.files.filter((file) => !removedFileIds.has(file.id)),
            persistedFileAttachments: draft.persistedFileAttachments.filter(
              (file) => !removedFileIds.has(file.id),
            ),
          };
          if (shouldRemoveDraft(nextDraft)) {
            delete nextDraftsByThreadId[threadId as ThreadId];
          } else {
            nextDraftsByThreadId[threadId as ThreadId] = nextDraft;
          }
        }
        return removedReferences.length > 0 ? { draftsByThreadId: nextDraftsByThreadId } : state;
      });
      return removedReferences;
    },
    setFileWatchForCompletion: (
      threadId: ThreadId,
      fileId: string,
      watchForCompletion: boolean,
    ) => {
      if (threadId.length === 0) {
        return;
      }
      set((state) => {
        const current = state.draftsByThreadId[threadId];
        if (!current) {
          return state;
        }
        const nextFiles = current.files.map((file) =>
          file.id === fileId && file.attachmentMode === "thread-reference"
            ? { ...file, watchForCompletion }
            : file,
        );
        if (nextFiles === current.files) {
          return state;
        }
        return {
          draftsByThreadId: {
            ...state.draftsByThreadId,
            [threadId]: {
              ...current,
              files: nextFiles,
            },
          },
        };
      });
    },
    clearPersistedAttachments: (threadId: ThreadId) => {
      if (threadId.length === 0) {
        return;
      }
      set((state) => {
        const current = state.draftsByThreadId[threadId];
        if (!current) {
          return state;
        }
        const nextDraft: ComposerThreadDraftState = {
          ...current,
          persistedAttachments: [],
          nonPersistedImageIds: [],
        };
        const nextDraftsByThreadId = { ...state.draftsByThreadId };
        if (shouldRemoveDraft(nextDraft)) {
          delete nextDraftsByThreadId[threadId];
        } else {
          nextDraftsByThreadId[threadId] = nextDraft;
        }
        return { draftsByThreadId: nextDraftsByThreadId };
      });
    },
    syncPersistedAttachments: (
      threadId: ThreadId,
      attachments: PersistedComposerImageAttachment[],
    ) => {
      if (threadId.length === 0) {
        return;
      }
      const attachmentIdSet = new Set(attachments.map((attachment) => attachment.id));
      set((state) => {
        const current = state.draftsByThreadId[threadId];
        if (!current) {
          return state;
        }
        const nextDraft: ComposerThreadDraftState = {
          ...current,
          persistedAttachments: attachments,
          nonPersistedImageIds: current.nonPersistedImageIds.filter(
            (id) => !attachmentIdSet.has(id),
          ),
        };
        const nextDraftsByThreadId = { ...state.draftsByThreadId };
        if (shouldRemoveDraft(nextDraft)) {
          delete nextDraftsByThreadId[threadId];
        } else {
          nextDraftsByThreadId[threadId] = nextDraft;
        }
        return { draftsByThreadId: nextDraftsByThreadId };
      });
      Promise.resolve().then(() => {
        verifyPersistedAttachments(threadId, attachments, composerDebouncedStorageFlush, set);
      });
    },
  };
}
