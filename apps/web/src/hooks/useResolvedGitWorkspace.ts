import type { ThreadId } from "@bigbud/contracts";

import { useComposerDraftStore } from "~/stores/composer";
import { useResolvedWorkspace } from "./useResolvedWorkspace";

export function useResolvedGitWorkspace(activeThreadId?: ThreadId | null) {
  const workspace = useResolvedWorkspace(activeThreadId);
  const selected = useComposerDraftStore((state) =>
    activeThreadId ? state.nextTurnWorkspaceByThreadId[activeThreadId] : undefined,
  );
  return selected && selected.executionTargetId === (workspace.executionTargetId ?? "local")
    ? { ...workspace, cwd: selected.cwd }
    : workspace;
}
