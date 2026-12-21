import { GripVerticalIcon } from "lucide-react";

import { SIDEBAR_COMPACT_ICON_SIZE_CLASS } from "./Sidebar.iconSizes";
import type { SortableProjectHandleProps } from "./SidebarProjectItem";

/** The dnd-kit grip that reorders a project; it never starts the native context drag. */
export function SidebarProjectReorderHandle(props: {
  label: string;
  handleProps: SortableProjectHandleProps;
}) {
  return (
    <button
      ref={props.handleProps.setActivatorNodeRef}
      type="button"
      aria-label={props.label}
      className="inline-flex size-3.5 shrink-0 cursor-grab items-center justify-center rounded-sm text-muted-foreground/60 transition-colors hover:text-foreground active:cursor-grabbing"
      onPointerDown={(event) => {
        event.stopPropagation();
      }}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
      {...props.handleProps.attributes}
      {...props.handleProps.listeners}
    >
      <GripVerticalIcon className={SIDEBAR_COMPACT_ICON_SIZE_CLASS} />
    </button>
  );
}
