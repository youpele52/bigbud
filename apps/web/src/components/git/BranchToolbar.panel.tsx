import type { ReactNode } from "react";
import { EllipsisIcon, FolderIcon } from "lucide-react";

import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";

export function GitPanelRepositoryLabel({ name }: { name: string }) {
  return (
    <div className="flex h-6 min-w-0 items-center gap-2 text-xs font-medium">
      <FolderIcon className="size-3 shrink-0" />
      <span className="truncate">{name}</span>
    </div>
  );
}

function PanelField({
  label,
  children,
  className = "",
}: {
  label: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={`min-w-0 border-r border-border/60 px-3 py-2 ${className}`}>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="min-w-0 [&_button]:max-w-full [&_button]:text-foreground [&_button]:font-medium [&_button]:px-0">
        {children}
      </div>
    </div>
  );
}

export function BranchToolbarPanelLayout({
  projectContext,
  project,
  worktree,
  branch,
  sync,
}: {
  projectContext?: ReactNode;
  project: ReactNode;
  worktree: ReactNode;
  branch: ReactNode;
  sync: ReactNode;
}) {
  return (
    <div className="@container min-w-0 [&_button]:gap-1.5 [-webkit-app-region:no-drag]">
      <div className="flex min-h-[3.75rem] min-w-0 items-stretch">
        {projectContext ? (
          <PanelField
            label="Current project"
            className="hidden w-1/4 max-w-60 shrink @min-[700px]:block"
          >
            {projectContext}
          </PanelField>
        ) : null}
        {project ? (
          <PanelField
            label="Current repository"
            className="hidden w-1/4 max-w-60 shrink @min-[500px]:block"
          >
            {project}
          </PanelField>
        ) : null}
        <PanelField label="Current branch" className="w-1/4 max-w-60 flex-1">
          {branch}
        </PanelField>
        {worktree ? (
          <PanelField
            label="Current worktree"
            className="hidden w-1/4 max-w-60 shrink @min-[600px]:block"
          >
            {worktree}
          </PanelField>
        ) : null}
        <div className="flex min-w-36 flex-1 flex-col-reverse justify-center gap-0.5 overflow-x-auto px-3 py-2">
          {sync}
        </div>
        {projectContext || project || worktree ? (
          <div
            className={
              projectContext
                ? "self-center @min-[700px]:hidden"
                : worktree
                  ? "self-center @min-[600px]:hidden"
                  : "self-center @min-[500px]:hidden"
            }
          >
            <Popover>
              <PopoverTrigger
                aria-label="More repository and worktree options"
                render={<Button variant="ghost" size="xs" />}
              >
                <EllipsisIcon className="size-4" />
              </PopoverTrigger>
              <PopoverPopup align="end" className="min-w-48">
                <div className="flex flex-col items-start gap-2 [&_button:not(:disabled)]:text-foreground">
                  {projectContext ? (
                    <div>
                      <span className="text-xs text-muted-foreground">Current project</span>
                      {projectContext}
                    </div>
                  ) : null}
                  {project}
                  {worktree}
                </div>
              </PopoverPopup>
            </Popover>
          </div>
        ) : null}
      </div>
    </div>
  );
}
