import { FolderLibraryIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ArrowLeftIcon, ArrowRightIcon } from "lucide-react";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import {
  Menu,
  MenuGroup,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuGroupLabel,
  MenuSeparator,
} from "../ui/menu";
import { openDirectoryInFilesPanel } from "../../stores/files/filesPanel.coordinator";
import { checkWorkspaceEntryKind } from "./useFilesPanelHistory";
import { notifyRemovedFileHistoryEntries } from "./FilesPanel.historyNotification";
import { recentFilePaths } from "../../stores/files/filesPanel.history";
import { recentFolderId } from "../../stores/files/filesPanel.recentFolders";
import { useFilesPanelStore } from "../../stores/files/filesPanel.store";
import { Button } from "../ui/button";
import { VscodeEntryIcon } from "../chat/common/VscodeEntryIcon";
import { useTheme } from "../../hooks/useTheme";

export const FilePreviewHistoryWorkspace = createContext<string | null>(null);
export interface FilePreviewRecentFolderWorkspaceValue {
  readonly key: string;
  readonly root: string;
  readonly executionTargetId?: string | undefined;
}
export const FilePreviewRecentFolderWorkspace =
  createContext<FilePreviewRecentFolderWorkspaceValue | null>(null);

async function selectFile(
  key: string,
  path: string,
  workspace: FilePreviewRecentFolderWorkspaceValue | null,
) {
  const current = useFilesPanelStore.getState();
  const latest = current.histories[key];
  if (
    !path ||
    current.workspaceKey !== key ||
    !latest ||
    !recentFilePaths(latest).includes(path) ||
    current.previewPath === path
  )
    return;

  let selectedState = current;
  let selectedHistory = latest;
  if (workspace) {
    const kind = await checkWorkspaceEntryKind(workspace.root, path, workspace.executionTargetId);
    const next = useFilesPanelStore.getState();
    const nextHistory = next.histories[key];
    if (
      next.workspaceKey !== key ||
      !nextHistory ||
      !recentFilePaths(nextHistory).includes(path) ||
      next.previewPath !== current.previewPath ||
      next.previewPosition !== current.previewPosition ||
      next.directoryNavigationRevision !== current.directoryNavigationRevision
    )
      return;
    if (kind === "directory") {
      next.removeHistoryPaths(key, [path]);
      openDirectoryInFilesPanel(path, workspace.root, workspace.executionTargetId);
      return;
    }
    if (kind === "missing") {
      const removedCount = next.removeHistoryPaths(key, [path]);
      notifyRemovedFileHistoryEntries(Math.max(removedCount, 1));
      return;
    }
    if (kind !== "file") return;
    selectedState = next;
    selectedHistory = nextHistory;
  }

  const index = selectedHistory.entries.map((entry) => entry.path).lastIndexOf(path);
  if (index >= 0) selectedState.moveHistory(index - selectedHistory.index);
  else selectedState.openPreview({ path, position: null, scrollTop: null });
}

export function FilePreviewHistoryButton(
  props: { recent: true } | { recent?: false; back?: boolean; canStep: boolean; step: () => void },
) {
  const key = useContext(FilePreviewHistoryWorkspace);
  const folderWorkspace = useContext(FilePreviewRecentFolderWorkspace);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const held = useRef(false);
  const label = props.recent ? "Recent files" : props.back ? "Back" : "Forward";
  const clear = () => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  };
  const anchor = useRef<HTMLButtonElement>(null);
  const [openedFor, setOpenedFor] = useState<string | null>(null);
  const history = useFilesPanelStore((state) =>
    key && state.workspaceKey === key ? state.histories[key] : undefined,
  );
  const folders = useFilesPanelStore((state) =>
    folderWorkspace ? state.recentFolders[folderWorkspace.key] : undefined,
  );
  const currentPath = useFilesPanelStore((state) => state.previewPath);
  const currentFolderPath = currentPath ? "\u0000" : folders?.[0] ? recentFolderId(folders[0]) : "";
  const menuKey = `files:${key ?? ""}:folders:${folderWorkspace?.key ?? ""}`;
  const hasRecentFiles = !!history && recentFilePaths(history).length > 0;
  const hasRecentFolders = !!folderWorkspace && !!folders?.length;
  useEffect(() => clear, [menuKey]);
  const open = (hasRecentFiles || hasRecentFolders) && openedFor === menuKey;
  const { resolvedTheme } = useTheme();
  // A workspace switch dismisses the menu; returning must not reopen it.
  if (openedFor !== null && !open) setOpenedFor(null);
  function menu() {
    clear();
    if (hasRecentFiles || hasRecentFolders) setOpenedFor(menuKey);
  }
  return (
    <Menu
      open={open}
      onOpenChange={(next) => {
        if (!next) setOpenedFor(null);
      }}
    >
      {props.recent ? (
        <Tooltip disabled={open}>
          <TooltipTrigger
            render={
              <Button
                ref={anchor}
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={label}
                aria-haspopup="menu"
                aria-expanded={open}
                disabled={!hasRecentFiles && !hasRecentFolders}
                onClick={() => (open ? setOpenedFor(null) : menu())}
              >
                <HugeiconsIcon
                  icon={FolderLibraryIcon}
                  size={16}
                  strokeWidth={1.5}
                  className="size-4"
                  aria-hidden="true"
                />
              </Button>
            }
          />
          <TooltipPopup side="bottom">{label}</TooltipPopup>
        </Tooltip>
      ) : (
        <Button
          ref={anchor}
          aria-expanded={open}
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={label}
          title={key ? `${label} · Hold to show recently viewed files` : label}
          aria-haspopup={key ? "menu" : undefined}
          disabled={!key && !props.canStep}
          className={!props.canStep ? "text-muted-foreground/50" : undefined}
          onPointerDown={(event) => {
            clear();
            held.current = false;
            if (!key || event.button !== 0 || !event.isPrimary) return;
            timer.current = setTimeout(() => {
              held.current = true;
              menu();
            }, 450);
          }}
          onPointerUp={clear}
          onPointerCancel={clear}
          onPointerLeave={clear}
          onBlur={clear}
          onClick={(event) => {
            if (props.canStep && (!held.current || event.detail === 0)) props.step();
            held.current = false;
          }}
          onContextMenu={(event) => {
            if (key) {
              event.preventDefault();
              event.stopPropagation();
              if (!held.current) menu();
            }
          }}
          onKeyDown={(event) => {
            if (key && event.key === "ArrowDown") {
              event.preventDefault();
              menu();
            }
          }}
        >
          {props.back ? <ArrowLeftIcon /> : <ArrowRightIcon />}
        </Button>
      )}
      {open && (
        <MenuPopup
          anchor={anchor}
          side="bottom"
          align="start"
          sideOffset={2}
          finalFocus={anchor}
          aria-label="Recently viewed files and folders"
          className="w-max min-w-[min(16rem,var(--available-width))] max-w-[min(28rem,var(--available-width))]"
        >
          {history && recentFilePaths(history).length ? (
            <MenuGroup>
              <MenuGroupLabel>Recent files</MenuGroupLabel>
              <MenuRadioGroup
                value={currentPath ?? ""}
                onValueChange={(path) => key && void selectFile(key, path, folderWorkspace)}
              >
                {recentFilePaths(history).map((path) => (
                  <MenuRadioItem
                    key={`file:${path}`}
                    value={path}
                    title={path}
                    className="w-full min-w-0"
                    contentClassName="flex w-full min-w-0 items-center gap-2"
                    closeOnClick
                  >
                    <VscodeEntryIcon
                      pathValue={path}
                      kind="file"
                      theme={resolvedTheme}
                      className="size-3.5 shrink-0"
                    />
                    <span data-recent-path-label className="min-w-0 truncate">
                      {path}
                    </span>
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
            </MenuGroup>
          ) : null}
          {folderWorkspace && folders?.length ? (
            <>
              {history && recentFilePaths(history).length ? <MenuSeparator /> : null}
              <MenuGroup>
                <MenuGroupLabel>Recent folders</MenuGroupLabel>
                <MenuRadioGroup
                  value={currentFolderPath}
                  onValueChange={(id) => {
                    const folder = folders.find((candidate) => recentFolderId(candidate) === id);
                    if (folder) {
                      openDirectoryInFilesPanel(folder.path, folder.root, folder.executionTargetId);
                    }
                  }}
                >
                  {folders.map((folder) => {
                    const id = recentFolderId(folder);
                    const label = folder.path || folder.root;
                    const detail =
                      !folder.path || folder.root === folderWorkspace.root
                        ? label
                        : `${label} · ${folder.root}`;
                    return (
                      <MenuRadioItem
                        key={`folder:${id}`}
                        value={id}
                        title={`${folder.root}${folder.path ? `/${folder.path}` : ""}`}
                        className="w-full min-w-0"
                        contentClassName="flex w-full min-w-0 items-center gap-2"
                        closeOnClick
                      >
                        <VscodeEntryIcon
                          pathValue={folder.path || folder.root}
                          kind="directory"
                          theme={resolvedTheme}
                          className="size-3.5 shrink-0"
                        />
                        <span data-recent-path-label className="min-w-0 truncate">
                          {detail}
                        </span>
                      </MenuRadioItem>
                    );
                  })}
                </MenuRadioGroup>
              </MenuGroup>
            </>
          ) : null}
        </MenuPopup>
      )}
    </Menu>
  );
}
