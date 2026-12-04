import type { ThreadId } from "@bigbud/contracts";

import type { PersistedUiState, UiSidebarState } from "./ui.store.types";

/** Every Projects-tab section starts collapsed on a calm launch. */
export const CALM_SIDEBAR_SECTIONS = {
  chatsExpanded: false,
  favouritesExpanded: false,
  projectsExpanded: false,
  remoteWorkspacesExpanded: false,
} as const satisfies Pick<
  UiSidebarState,
  "chatsExpanded" | "favouritesExpanded" | "projectsExpanded" | "remoteWorkspacesExpanded"
>;

/** Collapses every section and every remembered project and remote workspace. */
export function calmPersistedUiState(parsed: PersistedUiState): PersistedUiState {
  const projectCwds = [
    ...(Array.isArray(parsed.collapsedProjectCwds) ? parsed.collapsedProjectCwds : []),
    ...(Array.isArray(parsed.expandedProjectCwds) ? parsed.expandedProjectCwds : []),
  ].filter((cwd) => typeof cwd === "string" && cwd.length > 0);
  return {
    ...parsed,
    ...CALM_SIDEBAR_SECTIONS,
    collapsedProjectCwds: [...new Set(projectCwds)],
    expandedProjectCwds: [],
  };
}

let calmRevealThreadId: ThreadId | null = null;

/** Records the chat a calm launch restores, so its first reveal can stay minimal. */
export function rememberCalmStartupRevealThread(threadId: ThreadId | null): void {
  calmRevealThreadId = threadId;
}

/**
 * True while the calm launch's restored chat is pinned: Pinned alone reveals it, so its project
 * section stays collapsed, including when the reveal re-runs as its project or pin state loads.
 * Pin state comes from the thread itself (`pinnedAt`), so it is known at the first activation.
 * Activating any other chat ends the calm reveal for the session.
 */
export function shouldSkipCalmStartupContextReveal(threadId: ThreadId, pinned: boolean): boolean {
  if (calmRevealThreadId === null) return false;
  if (calmRevealThreadId !== threadId) {
    calmRevealThreadId = null;
    return false;
  }
  return pinned;
}
