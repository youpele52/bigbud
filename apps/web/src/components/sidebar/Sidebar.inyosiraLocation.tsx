import { Comment03Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";

import { WorkspaceKindIcon } from "../project/WorkspaceKindIcon";
import { SIDEBAR_COMPACT_ICON_SIZE_CLASS } from "./Sidebar.iconSizes";
import type { InyosiraLocation } from "./Sidebar.inyosira.logic";

const ICON_CLASS = `${SIDEBAR_COMPACT_ICON_SIZE_CLASS} shrink-0 text-muted-foreground/60`;

/** The smaller second line of an Inyosira row: Chat, a local project, or a remote workspace. */
export function SidebarInyosiraLocationLine({ location }: { location: InyosiraLocation }) {
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-[10px] text-muted-foreground/70">
      {location.kind === "chat" ? (
        <HugeiconsIcon
          aria-hidden="true"
          className={ICON_CLASS}
          icon={Comment03Icon}
          size={12}
          strokeWidth={1.5}
        />
      ) : (
        <WorkspaceKindIcon className={ICON_CLASS} workspaceExecutionTargetId={location.targetId} />
      )}
      <span className="min-w-0 truncate">{location.label}</span>
    </span>
  );
}
