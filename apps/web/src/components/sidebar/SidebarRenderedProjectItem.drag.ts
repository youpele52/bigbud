import type { ProjectId } from "@bigbud/contracts";
import type { DragEvent } from "react";

import {
  BIGBUD_PROJECT_CONTEXT_DRAG_MIME,
  serializeProjectContextDragPayload,
} from "./projectPanel.dnd";
import { isChatsSidebarProject } from "./SidebarRenderedProjectItem.types";

interface ProjectContextDragSource {
  readonly id: ProjectId;
  readonly name: string;
  readonly deletingAt?: string | null | undefined;
}

/** The built-in Chats project, a project being renamed and one being deleted are never context. */
export function canDragProjectContext(input: {
  readonly project: ProjectContextDragSource;
  readonly isRenaming: boolean;
}): boolean {
  return (
    !isChatsSidebarProject(input.project.id) &&
    !input.isRenaming &&
    (input.project.deletingAt ?? null) === null
  );
}

export function writeProjectContextDragData(
  dataTransfer: DataTransfer,
  project: Pick<ProjectContextDragSource, "id" | "name">,
): void {
  dataTransfer.effectAllowed = "copy";
  dataTransfer.setData(
    BIGBUD_PROJECT_CONTEXT_DRAG_MIME,
    serializeProjectContextDragPayload({ projectId: project.id, name: project.name }),
  );
  dataTransfer.setData("text/plain", project.name);
}

/**
 * Native drag props for the project title button. The dnd-kit reorder grip stays a sibling with its
 * own pointer listeners, so this never starts a reorder. `onDragStart` lets the row cancel a swipe
 * that the same pointer gesture may have begun.
 */
export function projectContextDragProps(input: {
  readonly project: ProjectContextDragSource;
  readonly isRenaming: boolean;
  readonly onDragStart: () => void;
}): {
  draggable: boolean;
  onDragStart?: (event: DragEvent<HTMLElement>) => void;
} {
  if (!canDragProjectContext(input)) return { draggable: false };
  return {
    draggable: true,
    onDragStart: (event) => {
      input.onDragStart();
      writeProjectContextDragData(event.dataTransfer, input.project);
    },
  };
}
