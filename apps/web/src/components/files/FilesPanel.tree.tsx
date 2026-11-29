import type { ProjectEntry } from "@bigbud/contracts";
import { ChevronRightIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";
import { VscodeEntryIcon } from "../chat/common/VscodeEntryIcon";
import { WorkspaceRequestStatus } from "../common/WorkspaceRequestStatus";
import { FILE_EDIT_READ_ONLY_COPY } from "./fileEditEligibility";
import { EMPTY_ENTRIES, entryName, type DirectoryState } from "./FilesPanel.shared";
import { joinWorkspaceEntryPath, writeFilesPanelDragEntry } from "./filesPanel.dnd";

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

    return (
      <div key={entry.path}>
        <button
          type="button"
          aria-current={!isDirectory && props.previewPath === entry.path ? "page" : undefined}
          aria-disabled={inert || undefined}
          title={undecodable ? FILE_EDIT_READ_ONLY_COPY.nameNotUtf8 : undefined}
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
              })
            )
              event.preventDefault();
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
          <span className="truncate text-xs text-foreground/80">{name}</span>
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
