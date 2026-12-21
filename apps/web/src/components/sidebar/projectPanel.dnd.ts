import { type ProjectId } from "@bigbud/contracts";

import { isReferenceDragId } from "./threadPanel.dnd";

export const BIGBUD_PROJECT_CONTEXT_DRAG_MIME = "application/x-bigbud-project-context";

/** Identity only: the server resolves the project's host, path and threads from `projectId`. */
export interface ProjectContextDragPayload {
  projectId: ProjectId;
  name: string;
}

export function serializeProjectContextDragPayload(payload: ProjectContextDragPayload): string {
  return JSON.stringify(payload);
}

export function parseProjectContextDragPayload(value: string): ProjectContextDragPayload | null {
  try {
    const parsed = JSON.parse(value) as Partial<ProjectContextDragPayload> | null;
    if (
      !isReferenceDragId(parsed?.projectId) ||
      typeof parsed.name !== "string" ||
      parsed.name.length === 0
    ) {
      return null;
    }
    return {
      projectId: parsed.projectId,
      name: parsed.name,
    };
  } catch {
    return null;
  }
}
