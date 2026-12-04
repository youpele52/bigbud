import * as Rpc from "effect/unstable/rpc/Rpc";

import { WS_METHODS } from "../constants/websocket.constant";
import { WsProjectsReadPreviewRpcs } from "./rpc.workspace.readPreview";
import {
  KanbanCard,
  KanbanCreateError,
  KanbanCreateInput,
  KanbanDeleteError,
  KanbanDeleteInput,
  KanbanDeleteResult,
  KanbanGetError,
  KanbanGetInput,
  KanbanListError,
  KanbanListInput,
  KanbanListResult,
  KanbanMoveError,
  KanbanMoveInput,
  KanbanReorderError,
  KanbanReorderInput,
  KanbanUpdateError,
  KanbanUpdateInput,
} from "./kanban";
import {
  Note,
  NotesCreateError,
  NotesCreateInput,
  NotesDeleteError,
  NotesDeleteInput,
  NotesDeleteResult,
  NotesGetError,
  NotesGetInput,
  NotesListError,
  NotesListInput,
  NotesListResult,
  NotesUpdateError,
  NotesUpdateInput,
} from "./notes";
import { TeachListProjectsError, TeachListProjectsInput, TeachListProjectsResult } from "./teach";
import {
  ProjectDirectoryWatchError,
  ProjectDirectoryWatchEvent,
  ProjectDirectoryWatchInput,
  ProjectListDirectoryError,
  ProjectListDirectoryInput,
  ProjectListDirectoryResult,
  ProjectReadFilePreviewError,
  ProjectReadFilePreviewInput,
  ProjectReadFilePreviewResult,
  ProjectSearchFileContentsError,
  ProjectSearchFileContentsInput,
  ProjectSearchFileContentsResult,
  ProjectSearchEntriesError,
  ProjectSearchEntriesInput,
  ProjectSearchEntriesResult,
  ProjectWriteFileError,
  ProjectWriteFileInput,
  ProjectWriteFileResult,
} from "../workspace/project";
import {
  ProjectWriteFileProgress,
  ProjectWriteFileProgressInput,
  ProjectWriteFileUploadInput,
  ProjectWriteFileUploadResult,
} from "../workspace/projectWritePatch";
import {
  ProjectCreateDirectoryInput,
  ProjectCreateDirectoryResult,
  ProjectDeleteEntryInput,
  ProjectDeleteEntryResult,
  ProjectEntryActions,
  ProjectEntryActionsInput,
  ProjectEntryMutationError,
} from "../workspace/projectEntryMutation";

export const WsProjectsSearchEntriesRpc = Rpc.make(WS_METHODS.projectsSearchEntries, {
  payload: ProjectSearchEntriesInput,
  success: ProjectSearchEntriesResult,
  error: ProjectSearchEntriesError,
});

export const WsProjectsSearchFileContentsRpc = Rpc.make(WS_METHODS.projectsSearchFileContents, {
  payload: ProjectSearchFileContentsInput,
  success: ProjectSearchFileContentsResult,
  error: ProjectSearchFileContentsError,
});

export const WsProjectsListDirectoryRpc = Rpc.make(WS_METHODS.projectsListDirectory, {
  payload: ProjectListDirectoryInput,
  success: ProjectListDirectoryResult,
  error: ProjectListDirectoryError,
});

export const WsSubscribeProjectDirectoryChangesRpc = Rpc.make(
  WS_METHODS.subscribeProjectDirectoryChanges,
  {
    payload: ProjectDirectoryWatchInput,
    success: ProjectDirectoryWatchEvent,
    error: ProjectDirectoryWatchError,
    stream: true,
  },
);

export const WsProjectsReadFilePreviewRpc = Rpc.make(WS_METHODS.projectsReadFilePreview, {
  payload: ProjectReadFilePreviewInput,
  success: ProjectReadFilePreviewResult,
  error: ProjectReadFilePreviewError,
});

export const WsProjectsWriteFileRpc = Rpc.make(WS_METHODS.projectsWriteFile, {
  payload: ProjectWriteFileInput,
  success: ProjectWriteFileResult,
  error: ProjectWriteFileError,
});

/**
 * E4c review finding 1: one part of a large patch save's inserted bytes, sent before the save
 * so no single message carries the whole insert.
 */
export const WsProjectsWriteFileUploadRpc = Rpc.make(WS_METHODS.projectsWriteFileUpload, {
  payload: ProjectWriteFileUploadInput,
  success: ProjectWriteFileUploadResult,
  error: ProjectWriteFileError,
});

/** E4c: how far a large patch save has got (polled by the app while it runs). */
export const WsProjectsWriteFileProgressRpc = Rpc.make(WS_METHODS.projectsWriteFileProgress, {
  payload: ProjectWriteFileProgressInput,
  success: ProjectWriteFileProgress,
});

export const WsProjectsEntryActionsRpc = Rpc.make(WS_METHODS.projectsEntryActions, {
  payload: ProjectEntryActionsInput,
  success: ProjectEntryActions,
});

export const WsProjectsCreateDirectoryRpc = Rpc.make(WS_METHODS.projectsCreateDirectory, {
  payload: ProjectCreateDirectoryInput,
  success: ProjectCreateDirectoryResult,
  error: ProjectEntryMutationError,
});

export const WsProjectsDeleteEntryRpc = Rpc.make(WS_METHODS.projectsDeleteEntry, {
  payload: ProjectDeleteEntryInput,
  success: ProjectDeleteEntryResult,
  error: ProjectEntryMutationError,
});

export const WsNotesListRpc = Rpc.make(WS_METHODS.notesList, {
  payload: NotesListInput,
  success: NotesListResult,
  error: NotesListError,
});

export const WsNotesGetRpc = Rpc.make(WS_METHODS.notesGet, {
  payload: NotesGetInput,
  success: Note,
  error: NotesGetError,
});

export const WsNotesCreateRpc = Rpc.make(WS_METHODS.notesCreate, {
  payload: NotesCreateInput,
  success: Note,
  error: NotesCreateError,
});

export const WsNotesUpdateRpc = Rpc.make(WS_METHODS.notesUpdate, {
  payload: NotesUpdateInput,
  success: Note,
  error: NotesUpdateError,
});

export const WsNotesDeleteRpc = Rpc.make(WS_METHODS.notesDelete, {
  payload: NotesDeleteInput,
  success: NotesDeleteResult,
  error: NotesDeleteError,
});

export const WsKanbanListRpc = Rpc.make(WS_METHODS.kanbanList, {
  payload: KanbanListInput,
  success: KanbanListResult,
  error: KanbanListError,
});

export const WsKanbanGetRpc = Rpc.make(WS_METHODS.kanbanGet, {
  payload: KanbanGetInput,
  success: KanbanCard,
  error: KanbanGetError,
});

export const WsKanbanCreateRpc = Rpc.make(WS_METHODS.kanbanCreate, {
  payload: KanbanCreateInput,
  success: KanbanCard,
  error: KanbanCreateError,
});

export const WsKanbanUpdateRpc = Rpc.make(WS_METHODS.kanbanUpdate, {
  payload: KanbanUpdateInput,
  success: KanbanCard,
  error: KanbanUpdateError,
});

export const WsKanbanDeleteRpc = Rpc.make(WS_METHODS.kanbanDelete, {
  payload: KanbanDeleteInput,
  success: KanbanDeleteResult,
  error: KanbanDeleteError,
});

export const WsKanbanMoveRpc = Rpc.make(WS_METHODS.kanbanMove, {
  payload: KanbanMoveInput,
  success: KanbanCard,
  error: KanbanMoveError,
});

export const WsKanbanReorderRpc = Rpc.make(WS_METHODS.kanbanReorder, {
  payload: KanbanReorderInput,
  success: KanbanCard,
  error: KanbanReorderError,
});

export const WsTeachListProjectsRpc = Rpc.make(WS_METHODS.teachListProjects, {
  payload: TeachListProjectsInput,
  success: TeachListProjectsResult,
  error: TeachListProjectsError,
});

/**
 * E4c patch-save companions of `projects.writeFile` (progress polling, upload parts), and the
 * E4d preview companions (text parts, file stat).
 */
export const WsProjectsWritePatchRpcs = [
  WsProjectsWriteFileProgressRpc,
  WsProjectsWriteFileUploadRpc,
  ...WsProjectsReadPreviewRpcs,
] as const;
