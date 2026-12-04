import { HugeiconsIcon } from "@hugeicons/react";
import { CloudIcon } from "@hugeicons/core-free-icons";
import { PlusIcon } from "lucide-react";
import { WorkspaceKindIcon } from "../project/WorkspaceKindIcon";
import { type RefObject } from "react";
import type { SidebarTopLevelHeaderProps } from "./SidebarSectionLabel";
import {
  type SidebarProjectSortOrder,
  type SidebarThreadSortOrder,
} from "@bigbud/contracts/settings";
import { StatusBanner } from "../common/StatusBanner";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { SidebarGroup } from "../ui/sidebar";
import { ProjectSortMenu, type SortableProjectHandleProps } from "./SidebarProjectItem";
import { SIDEBAR_COMPACT_ICON_SIZE_CLASS, SIDEBAR_ICON_SIZE_CLASS } from "./Sidebar.iconSizes";
import { SidebarNewProjectFlow } from "./SidebarNewProjectFlow";
import { SidebarProjectList, type RenderedProject } from "./SidebarProjectList";
import { SidebarRenderedProjectItem } from "./SidebarRenderedProjectItem";
import { type RenderedProjectData } from "./SidebarRenderedProjectItem.types";
import { isRemoteExecutionTargetId } from "./Sidebar.remoteWorkspaces.logic";
import { resolveWorkspaceExecutionTargetId } from "../../lib/providerExecutionTargets";
import { SidebarSectionLabel } from "./SidebarSectionLabel";
import type { RenderedProjectEntry, SharedProjectItemProps } from "./Sidebar.types";

interface DesktopUpdateButtonProps {
  action: "download" | "install" | "open-download" | "none";
  disabled: boolean;
  onClick: () => void;
}

interface SidebarProjectsSectionProps {
  scope: "local" | "remote";
  headerProps?: SidebarTopLevelHeaderProps;
  // ARM64 warning banner
  showArm64IntelBuildWarning: boolean;
  arm64IntelBuildWarningDescription: string | null;
  desktopUpdateButton: DesktopUpdateButtonProps;
  // Projects header controls
  appSettingsSidebarProjectSortOrder: SidebarProjectSortOrder;
  appSettingsSidebarThreadSortOrder: SidebarThreadSortOrder;
  onProjectSortOrderChange: (sortOrder: SidebarProjectSortOrder) => void;
  onThreadSortOrderChange: (sortOrder: SidebarThreadSortOrder) => void;
  shouldShowProjectPathEntry: boolean;
  handleStartAddProject: () => void;
  openRemoteWorkspaceDialog: () => void;
  onCloseMobileSidebar: () => void;
  // New project flow
  isElectron: boolean;
  newCwd: string;
  isPickingFolder: boolean;
  isAddingProject: boolean;
  addProjectError: string | null;
  addProjectInputRef: RefObject<HTMLInputElement | null>;
  onCwdChange: (cwd: string) => void;
  onClearError: () => void;
  onPickFolder: () => void;
  onAdd: (title: string) => void;
  onCancelAdd: () => void;
  // Project list
  renderedProjects: RenderedProjectEntry[];
  isExpanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  isRemoteWorkspacesExpanded: boolean;
  onRemoteWorkspacesExpandedChange: (expanded: boolean) => void;
  isManualProjectSorting: boolean;
  onDragStart: (event: import("@dnd-kit/core").DragStartEvent) => void;
  onDragEnd: (event: import("@dnd-kit/core").DragEndEvent) => void;
  onDragCancel: (event: import("@dnd-kit/core").DragCancelEvent) => void;
  sharedProjectItemProps: SharedProjectItemProps;
}

/** The main projects panel in the sidebar: warning banner, sort controls, add-project flow, and the project list. */
export function SidebarProjectsSection({
  scope,
  headerProps,
  showArm64IntelBuildWarning,
  arm64IntelBuildWarningDescription,
  desktopUpdateButton,
  appSettingsSidebarProjectSortOrder,
  appSettingsSidebarThreadSortOrder,
  onProjectSortOrderChange,
  onThreadSortOrderChange,
  shouldShowProjectPathEntry,
  handleStartAddProject,
  openRemoteWorkspaceDialog,
  onCloseMobileSidebar,
  isElectron,
  newCwd,
  isPickingFolder,
  isAddingProject,
  addProjectError,
  addProjectInputRef,
  onCwdChange,
  onClearError,
  onPickFolder,
  onAdd,
  onCancelAdd,
  renderedProjects,
  isExpanded,
  onExpandedChange,
  isRemoteWorkspacesExpanded,
  onRemoteWorkspacesExpandedChange,
  isManualProjectSorting,
  onDragStart,
  onDragEnd,
  onDragCancel,
  sharedProjectItemProps,
}: SidebarProjectsSectionProps) {
  const localProjects = renderedProjects.filter(
    (entry) => !isRemoteExecutionTargetId(resolveWorkspaceExecutionTargetId(entry.project)),
  );
  const remoteWorkspaces = renderedProjects.filter((entry) =>
    isRemoteExecutionTargetId(resolveWorkspaceExecutionTargetId(entry.project)),
  );

  return (
    <>
      {scope === "local" && showArm64IntelBuildWarning && arm64IntelBuildWarningDescription ? (
        <SidebarGroup className="px-2 pt-2 pb-0">
          <StatusBanner
            dismissalKey={["desktop", "arm64-intel-build"]}
            dismissLabel="Dismiss Intel build warning"
            variant="warning"
            className="rounded-2xl"
            title="Intel build on Apple Silicon"
            description={arm64IntelBuildWarningDescription}
            action={
              desktopUpdateButton.action !== "none" ? (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={desktopUpdateButton.disabled}
                  onClick={desktopUpdateButton.onClick}
                >
                  {desktopUpdateButton.action === "download"
                    ? "Download ARM build"
                    : "Install ARM build"}
                </Button>
              ) : null
            }
          />
        </SidebarGroup>
      ) : null}
      {scope === "local" ? (
        <SidebarGroup className="px-2 py-0">
          <SidebarSectionLabel
            {...headerProps}
            isExpanded={isExpanded}
            onExpandedChange={onExpandedChange}
            actions={
              <>
                <ProjectSortMenu
                  projectSortOrder={appSettingsSidebarProjectSortOrder}
                  threadSortOrder={appSettingsSidebarThreadSortOrder}
                  onProjectSortOrderChange={onProjectSortOrderChange}
                  onThreadSortOrderChange={onThreadSortOrderChange}
                />
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        aria-label={
                          shouldShowProjectPathEntry ? "Cancel new project" : "New project"
                        }
                        aria-pressed={shouldShowProjectPathEntry}
                        className="inline-flex size-5 cursor-pointer items-center justify-center rounded-md text-muted-foreground/60 transition-colors hover:bg-accent hover:text-foreground"
                        onClick={() => {
                          onCloseMobileSidebar();
                          handleStartAddProject();
                        }}
                      />
                    }
                  >
                    <PlusIcon
                      className={`${SIDEBAR_COMPACT_ICON_SIZE_CLASS} transition-transform duration-150 ${
                        shouldShowProjectPathEntry ? "rotate-45" : "rotate-0"
                      }`}
                    />
                  </TooltipTrigger>
                  <TooltipPopup side="right">
                    {shouldShowProjectPathEntry ? "Cancel new project" : "New project"}
                  </TooltipPopup>
                </Tooltip>
              </>
            }
          >
            <span className="inline-flex items-center gap-1.5">
              <WorkspaceKindIcon
                className={SIDEBAR_ICON_SIZE_CLASS}
                workspaceExecutionTargetId={null}
              />
              Projects
            </span>
          </SidebarSectionLabel>

          <div>
            {shouldShowProjectPathEntry && (
              <SidebarNewProjectFlow
                isElectron={isElectron}
                newCwd={newCwd}
                isPickingFolder={isPickingFolder}
                isAddingProject={isAddingProject}
                addProjectError={addProjectError}
                addProjectInputRef={addProjectInputRef}
                onCwdChange={onCwdChange}
                onClearError={onClearError}
                onPickFolder={onPickFolder}
                onAdd={onAdd}
                onCancel={onCancelAdd}
              />
            )}

            {isExpanded ? (
              <SidebarProjectList
                renderedProjects={localProjects as unknown as RenderedProject[]}
                isManualSorting={isManualProjectSorting}
                hasProjects={localProjects.length > 0}
                showEmptyState={false}
                showLoadMore
                catalogScope="local"
                onDragStart={onDragStart}
                onDragEnd={onDragEnd}
                onDragCancel={onDragCancel}
                renderProjectItem={(rp, dragHandleProps) => (
                  <SidebarRenderedProjectItem
                    {...sharedProjectItemProps}
                    {...(rp as unknown as RenderedProjectData)}
                    dragHandleProps={dragHandleProps as SortableProjectHandleProps | null}
                  />
                )}
              />
            ) : null}
          </div>
        </SidebarGroup>
      ) : null}
      {scope === "remote" ? (
        <SidebarGroup className="px-2 py-0">
          <SidebarSectionLabel
            {...headerProps}
            isExpanded={isRemoteWorkspacesExpanded}
            onExpandedChange={onRemoteWorkspacesExpandedChange}
            actions={
              <>
                <ProjectSortMenu
                  scope="remote"
                  projectSortOrder={appSettingsSidebarProjectSortOrder}
                  threadSortOrder={appSettingsSidebarThreadSortOrder}
                  onProjectSortOrderChange={onProjectSortOrderChange}
                  onThreadSortOrderChange={onThreadSortOrderChange}
                />
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        aria-label="Add remote workspace"
                        className="inline-flex size-5 items-center justify-center rounded-md text-muted-foreground/60 transition-colors hover:bg-accent hover:text-foreground"
                        onClick={() => {
                          onCloseMobileSidebar();
                          openRemoteWorkspaceDialog();
                        }}
                      />
                    }
                  >
                    <PlusIcon className={SIDEBAR_COMPACT_ICON_SIZE_CLASS} />
                  </TooltipTrigger>
                  <TooltipPopup side="right">Add remote workspace</TooltipPopup>
                </Tooltip>
              </>
            }
          >
            <span className="inline-flex items-center gap-1.5">
              <HugeiconsIcon
                aria-hidden="true"
                className={SIDEBAR_ICON_SIZE_CLASS}
                icon={CloudIcon}
                size={14}
                strokeWidth={1.5}
              />
              Remote Workspaces
            </span>
          </SidebarSectionLabel>

          <div>
            {isRemoteWorkspacesExpanded ? (
              <SidebarProjectList
                renderedProjects={remoteWorkspaces as unknown as RenderedProject[]}
                isManualSorting={isManualProjectSorting}
                hasProjects={remoteWorkspaces.length > 0}
                showEmptyState={false}
                showLoadMore
                catalogScope="remote"
                onDragStart={onDragStart}
                onDragEnd={onDragEnd}
                onDragCancel={onDragCancel}
                renderProjectItem={(rp, dragHandleProps) => (
                  <SidebarRenderedProjectItem
                    {...sharedProjectItemProps}
                    {...(rp as unknown as RenderedProjectData)}
                    dragHandleProps={dragHandleProps as SortableProjectHandleProps | null}
                  />
                )}
              />
            ) : null}
          </div>
        </SidebarGroup>
      ) : null}
    </>
  );
}
