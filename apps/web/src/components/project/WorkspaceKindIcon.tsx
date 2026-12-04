import { WorkspaceKindGlyph } from "./WorkspaceKindGlyph";
import { useWorkspaceKindState } from "./WorkspaceKindIcon.logic";

/** The one workspace kind icon used by sidebar lists, Inyosira rows and project pickers. Kind and
 * status come from existing state; see `useWorkspaceKindState`. */
export function WorkspaceKindIcon({
  className,
  label,
  workspaceExecutionTargetId,
}: {
  className?: string;
  /** Accessible workspace name; when absent the icon is decorative (the row names it). */
  label?: string | null;
  workspaceExecutionTargetId: string | null | undefined;
}) {
  const state = useWorkspaceKindState(workspaceExecutionTargetId);
  const accessibleLabel = label
    ? state.statusLabel
      ? `${label}: ${state.statusLabel}`
      : label
    : null;
  return (
    <span
      {...(accessibleLabel
        ? { role: "img", "aria-label": accessibleLabel, title: accessibleLabel }
        : { "aria-hidden": true, ...(state.statusLabel ? { title: state.statusLabel } : {}) })}
      data-workspace-kind={state.kind}
      data-status={state.status}
      {...(state.connectionState ? { "data-connection-state": state.connectionState } : {})}
      className="inline-flex shrink-0"
    >
      <WorkspaceKindGlyph className={className} kind={state.kind} status={state.status} />
    </span>
  );
}
