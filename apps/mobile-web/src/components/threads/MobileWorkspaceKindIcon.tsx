import { resolveWorkspaceKind } from "@bigbud/shared/workspaceKind";
import { WorkspaceKindGlyph } from "~/components/project/WorkspaceKindGlyph";

import { cn } from "../../lib/cn";
import { SIDEBAR_ICON_SIZE_CLASS } from "./threads.iconSizes";

/** Mobile workspace kind icon: laptop for local projects, cloud-server for remote workspaces.
 * Mobile has no remote-access reachability or bound-backend window, so no status dot is shown. */
export function MobileWorkspaceKindIcon({
  className,
  workspaceExecutionTargetId,
}: {
  className?: string | undefined;
  workspaceExecutionTargetId: string | null | undefined;
}) {
  const kind = resolveWorkspaceKind({ workspaceExecutionTargetId, isBoundBackendWindow: false });
  return (
    <span className="inline-flex shrink-0" data-workspace-kind={kind}>
      <WorkspaceKindGlyph
        className={cn(SIDEBAR_ICON_SIZE_CLASS, "shrink-0 text-muted-foreground/70", className)}
        kind={kind}
        status="none"
      />
    </span>
  );
}
