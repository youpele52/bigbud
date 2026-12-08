import type { ProjectEntry } from "@bigbud/contracts";
import { LOCAL_EXECUTION_TARGET_ID } from "@bigbud/contracts/core/baseSchemas";
import { ChevronRightIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";
import type { NativeUploadRefreshTarget } from "./FilesPanel.nativeUploadRefresh";
import { VscodeEntryIcon } from "../chat/common/VscodeEntryIcon";
import { WorkspaceRequestStatus } from "../common/WorkspaceRequestStatus";
import { parentRelativePath } from "./FilesPanel.entryActions.logic";
import { FILE_EDIT_READ_ONLY_COPY } from "./fileEditEligibility";
import { EMPTY_ENTRIES, entryName, type DirectoryState } from "./FilesPanel.shared";
import {
  BIGBUD_FILES_PANEL_DRAG_MIME,
  joinWorkspaceEntryPath,
  parseFilesPanelDragEntry,
  writeFilesPanelDragEntry,
} from "./filesPanel.dnd";
import {
  REMOTE_TO_REMOTE_REFUSAL,
  routeTransferDrop,
  workspaceRelativePath,
} from "../transfers/transferDrop.logic";
import { downloadRemoteEntryToWorkspace } from "../transfers/fileTransferActions";
import { toastManager } from "../ui/toast";
import {
  canStartFinderDrag,
  dragRemoteItemToFinder,
  finderDragRowRect,
} from "../transfers/finderPromise";
import { uploadNativeDrop } from "../transfers/nativeUpload";

/** The inline new-entry input, rendered first inside `parentPath` ("" is the root). */
export interface FilesPanelPendingEntrySlot {
  readonly parentPath: string;
  readonly render: (depth: number) => ReactNode;
}

interface FilesPanelTreeProps {
  entries: ReadonlyArray<ProjectEntry>;
  pendingEntry?: FilesPanelPendingEntrySlot | null | undefined;
  depth: number;
  workspaceRoot: string | null;
  previewPath: string | null;
  resolvedTheme: "light" | "dark";
  expandedDirectories: Readonly<Record<string, boolean>>;
  directoryStateByPath: Readonly<Record<string, DirectoryState>>;
  remote?: boolean | undefined;
  /** Names the SSH host in a remote folder's error "Details". */
  executionTargetId?: string | undefined;
  onRetryDirectory?: ((path: string) => void) | undefined;
  onNativeUploadStarted?: ((target: NativeUploadRefreshTarget) => void) | undefined;
  onToggleDirectory: (entry: ProjectEntry) => void;
  onOpenFile: (entry: ProjectEntry) => void;
  onOpenContextMenu: (input: {
    path: string;
    kind: "file" | "directory";
    x: number;
    y: number;
  }) => void;
}

export function renderFilesPanelTree(props: FilesPanelTreeProps): ReactNode {
  return props.entries.map((entry) => {
    const expanded = props.expandedDirectories[entry.path] ?? false;
    const nestedState = props.directoryStateByPath[entry.path];
    const nestedEntries = nestedState?.entries ?? EMPTY_ENTRIES;
    const showNestedLoading = nestedState?.loading && nestedEntries.length === 0;
    const name = entryName(entry);
    const isDirectory = entry.kind === "directory";
    // An escaped non-UTF-8 name (E4a) is shown read only. A file opens read only by its raw
    // bytes (E4d); a folder never expands, and neither is dragged or offered file actions.
    const undecodable = entry.nameNotUtf8 === true;
    const inert = undecodable && isDirectory;
    const finderTarget =
      !undecodable &&
      props.remote &&
      typeof window !== "undefined" &&
      window.desktopBridge?.transferBeginFinderDrop
        ? props.executionTargetId
        : undefined;

    return (
      <div key={entry.path}>
        <button
          type="button"
          aria-current={!isDirectory && props.previewPath === entry.path ? "page" : undefined}
          aria-disabled={inert || undefined}
          title={
            undecodable
              ? FILE_EDIT_READ_ONLY_COPY.nameNotUtf8
              : finderTarget
                ? "Drag into the chat to attach, or drag the name to Finder to download."
                : props.remote && !isDirectory
                  ? "To drag this file to Finder, download it first, then drag it from Transfers."
                  : undefined
          }
          draggable={!undecodable}
          onDragStart={(event) => {
            if (undecodable || !props.workspaceRoot) {
              event.preventDefault();
              return;
            }
            const absolutePath = joinWorkspaceEntryPath(props.workspaceRoot, entry.path);
            if (
              !writeFilesPanelDragEntry(event.dataTransfer, {
                name,
                path: absolutePath,
                entryKind: isDirectory ? "directory" : "file",
                ...(props.remote && props.executionTargetId
                  ? {
                      executionTargetId: props.executionTargetId,
                      workspaceRoot: props.workspaceRoot,
                    }
                  : {}),
              })
            )
              event.preventDefault();
          }}
          onDragOver={(event) => {
            if (!props.workspaceRoot || (props.remote && !props.executionTargetId)) return;
            if (
              !event.dataTransfer.types.includes(BIGBUD_FILES_PANEL_DRAG_MIME) &&
              !event.dataTransfer.types.includes("Files")
            )
              return;
            event.preventDefault();
            event.dataTransfer.dropEffect = "copy";
          }}
          onDragEnter={(event) => {
            if (
              isDirectory &&
              (event.dataTransfer.types.includes(BIGBUD_FILES_PANEL_DRAG_MIME) ||
                event.dataTransfer.types.includes("Files"))
            ) {
              event.currentTarget.classList.add("bg-accent/60", "ring-1", "ring-primary/45");
            }
          }}
          onDragLeave={(event) => {
            event.currentTarget.classList.remove("bg-accent/60", "ring-1", "ring-primary/45");
          }}
          onDrop={(event) => {
            event.currentTarget.classList.remove("bg-accent/60", "ring-1", "ring-primary/45");
            if (!props.workspaceRoot || (props.remote && !props.executionTargetId)) return;
            if (
              event.dataTransfer.types.includes("Files") &&
              !event.dataTransfer.types.includes(BIGBUD_FILES_PANEL_DRAG_MIME)
            ) {
              const executionTargetId = props.executionTargetId;
              const workspaceRoot = props.workspaceRoot;
              if (!props.remote || !executionTargetId) return;
              event.preventDefault();
              event.stopPropagation();
              const relativePath = isDirectory
                ? entry.path
                : entry.parentPath || parentRelativePath(entry.path) || ".";
              void uploadNativeDrop({
                executionTargetId,
                workspaceRoot,
                relativePath,
                files: Array.from(event.dataTransfer.files),
              }).then((transferId) => {
                if (transferId) {
                  props.onNativeUploadStarted?.({
                    transferId,
                    executionTargetId,
                    workspaceRoot,
                    relativePath,
                  });
                }
              });
              return;
            }
            const payload = parseFilesPanelDragEntry(
              event.dataTransfer.getData(BIGBUD_FILES_PANEL_DRAG_MIME),
            );
            if (!payload?.executionTargetId) return;
            const route = routeTransferDrop({
              sourceExecutionTargetId: payload.executionTargetId,
              ...(props.remote && props.executionTargetId
                ? { destinationExecutionTargetId: props.executionTargetId }
                : {}),
              destinationIsLocal: !props.remote,
            });
            if (route === "same-host") return;
            event.preventDefault();
            event.stopPropagation();
            if (route === "refuse") {
              toastManager.add({
                type: "warning",
                title: "Remote-to-remote transfer unavailable",
                description: REMOTE_TO_REMOTE_REFUSAL,
              });
              return;
            }
            if (route === "download" && !props.remote && isDirectory && payload.workspaceRoot) {
              const sourceRelativePath = workspaceRelativePath(payload.workspaceRoot, payload.path);
              if (sourceRelativePath === null) return;
              void downloadRemoteEntryToWorkspace({
                sourceTargetId: payload.executionTargetId,
                sourceRoot: payload.workspaceRoot,
                sourceRelativePath,
                destinationTargetId: props.remote
                  ? (props.executionTargetId ?? LOCAL_EXECUTION_TARGET_ID)
                  : LOCAL_EXECUTION_TARGET_ID,
                destinationRoot: props.workspaceRoot,
                destinationRelativePath: entry.path,
              });
            }
          }}
          onClick={() => {
            if (inert) return;
            if (isDirectory) {
              props.onToggleDirectory(entry);
              return;
            }
            props.onOpenFile(entry);
          }}
          onDoubleClick={() => {
            if (isDirectory) return;
            props.onOpenFile(entry);
          }}
          onContextMenu={(event) => {
            event.preventDefault();
            event.stopPropagation();
            if (undecodable || !props.workspaceRoot) return;
            props.onOpenContextMenu({
              path: joinWorkspaceEntryPath(props.workspaceRoot, entry.path),
              kind: isDirectory ? "directory" : "file",
              x: event.clientX,
              y: event.clientY,
            });
          }}
          className={cn(
            "flex w-full cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-left hover:bg-accent/40",
            inert && "cursor-default hover:bg-transparent",
            !isDirectory &&
              props.previewPath === entry.path &&
              "bg-accent/45 text-accent-foreground",
          )}
          style={{ paddingLeft: `${8 + props.depth * 16}px` }}
        >
          {isDirectory ? (
            <ChevronRightIcon
              className={cn("size-3 shrink-0 transition-transform", expanded && "rotate-90")}
            />
          ) : (
            <span className="size-3 shrink-0" />
          )}
          <VscodeEntryIcon
            pathValue={entry.path}
            kind={isDirectory ? "directory" : "file"}
            theme={props.resolvedTheme}
            className="size-3.5 shrink-0"
          />
          <span
            // Not selectable: the native drag starts a moment after the gesture, and until then
            // the moving pointer would otherwise sweep a text selection across the panel.
            className={cn("truncate text-xs text-foreground/80", finderTarget && "select-none")}
            draggable={finderTarget ? true : undefined}
            data-finder-promise-name={finderTarget ? name : undefined}
            onDragStart={
              finderTarget && props.workspaceRoot
                ? (event) => {
                    // Otherwise the row's own drag below runs, for a drop inside the app.
                    if (!canStartFinderDrag(name)) return;
                    event.stopPropagation();
                    event.preventDefault();
                    void dragRemoteItemToFinder(
                      finderTarget,
                      props.workspaceRoot!,
                      entry.path,
                      name,
                      isDirectory ? "directory" : "file",
                      // The whole row, which is what the row's own HTML drag shows.
                      finderDragRowRect(
                        event.currentTarget.closest("button") ?? event.currentTarget,
                      ),
                    );
                  }
                : undefined
            }
          >
            {name}
          </span>
          {undecodable ? (
            <span className="ml-auto shrink-0 text-xs text-muted-foreground/70">Read only</span>
          ) : null}
        </button>
        {isDirectory && expanded ? (
          <div>
            {props.pendingEntry?.parentPath === entry.path
              ? props.pendingEntry.render(props.depth + 1)
              : null}
            {props.remote ? (
              <>
                {nestedState?.loading || nestedState?.error ? (
                  <div style={{ paddingLeft: `${16 + props.depth * 16}px` }}>
                    <WorkspaceRequestStatus
                      error={nestedState.error}
                      recovering={nestedState.recovering}
                      pending={nestedState.requestPending}
                      onRetry={() => props.onRetryDirectory?.(entry.path)}
                      sshDetails={nestedState.sshDetails}
                      executionTargetId={props.executionTargetId}
                    />
                  </div>
                ) : null}
                {renderFilesPanelTree({ ...props, entries: nestedEntries, depth: props.depth + 1 })}
              </>
            ) : showNestedLoading ? (
              <div
                className="px-2 py-1 text-xs text-muted-foreground/60"
                style={{ paddingLeft: `${24 + props.depth * 16}px` }}
              >
                Loading...
              </div>
            ) : nestedState?.error ? (
              <div
                className="px-2 py-1 text-xs text-destructive/80"
                style={{ paddingLeft: `${24 + props.depth * 16}px` }}
              >
                {nestedState.error}
              </div>
            ) : (
              renderFilesPanelTree({
                ...props,
                entries: nestedEntries,
                depth: props.depth + 1,
              })
            )}
          </div>
        ) : null}
      </div>
    );
  });
}
