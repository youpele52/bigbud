import type { ReactNode } from "react";
import type { ThreadId } from "@bigbud/contracts";
import BranchToolbar from "~/components/git/BranchToolbar";
import { BranchToolbarPanelLayout } from "~/components/git/BranchToolbar.panel";
import { BigbudLoader } from "~/components/layout/BigbudLoader";
import { isElectron } from "~/config/env";
import { cn } from "~/lib/utils";
import { Toggle, ToggleGroup } from "../ui/toggle-group";

export function GitPanelStateFrame({
  activeThreadId,
  picker,
  projectContext,
  children,
}: {
  activeThreadId?: ThreadId | null | undefined;
  picker: ReactNode;
  projectContext: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-[var(--app-shell-pane-fill)]">
      <div className={cn("border-b border-border/60", isElectron && "drag-region")}>
        {activeThreadId ? (
          <BranchToolbar
            threadId={activeThreadId}
            isGitRepo={false}
            panelRepository={picker}
            panelBranchFallback={<div className="h-6" />}
            panelSync={<div className="h-10" />}
          />
        ) : (
          <BranchToolbarPanelLayout
            project={picker}
            projectContext={projectContext}
            worktree={null}
            branch={<div className="h-6" />}
            sync={<div className="h-10" />}
          />
        )}
        <div className="flex min-h-12 items-center border-t border-border/60 px-3 py-2">
          <ToggleGroup aria-label="Switch Git panel view" variant="toolbar" size="xs" value={[]}>
            <Toggle value="changes" disabled>
              Changes
            </Toggle>
            <Toggle value="history" disabled>
              History
            </Toggle>
          </ToggleGroup>
        </div>
      </div>
      {children ?? <BigbudLoader className="flex-1" label="Loading git state..." />}
    </div>
  );
}
