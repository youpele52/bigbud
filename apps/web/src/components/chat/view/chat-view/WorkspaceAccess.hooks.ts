import { useCallback, useEffect, useRef, useState } from "react";
import type { ThreadId } from "@bigbud/contracts/core/baseSchemas";
import { readNativeApi } from "~/rpc/nativeApi";
import type { WorkspaceAccessApi, WorkspaceAccessSnapshot } from "~/rpc/workspaceAccess";

export function readWorkspaceAccessApi(): WorkspaceAccessApi | undefined {
  const orchestration = readNativeApi()?.orchestration;
  return (
    orchestration as (typeof orchestration & { workspaceAccess?: WorkspaceAccessApi }) | undefined
  )?.workspaceAccess;
}

export function useWorkspaceAccess(
  api: WorkspaceAccessApi | undefined,
  threadId: ThreadId,
  connecting: boolean,
) {
  const [snapshot, setSnapshot] = useState<WorkspaceAccessSnapshot | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);
  const sequence = useRef(0);
  const [refresh, setRefresh] = useState(0);
  const retry = () => setRefresh((value) => value + 1);

  const accept = useCallback(
    (next: WorkspaceAccessSnapshot | null) => {
      if (next && (next.threadId !== threadId || (next.task && next.task.threadId !== threadId))) {
        throw new Error("Workspace access belongs to another thread.");
      }
      setSnapshot(next);
      setError(null);
    },
    [threadId],
  );

  useEffect(() => {
    if (!api || connecting) return;
    let active = true;
    const load = () => {
      if (!active) return;
      const current = ++sequence.current;
      void api
        .get({ threadId })
        .then((next) => {
          if (active && sequence.current === current) accept(next);
        })
        .catch(() => {
          if (active && sequence.current === current)
            setError("Could not refresh workspace access.");
        });
    };
    const unsubscribe = api.subscribe({ threadId }, load);
    load();
    return () => {
      active = false;
      unsubscribe();
    };
  }, [accept, api, threadId, connecting, refresh]);

  async function submit(optionId?: string) {
    const task = snapshot?.task;
    if (!api || connecting || busy.current || error || !task) return;
    const { taskId, revision, question } = task;
    const ref = { threadId, taskId, revision };
    if (optionId !== undefined && !question) return;
    busy.current = true;
    setPending(true);
    const current = ++sequence.current;
    try {
      const next =
        optionId !== undefined && question
          ? await api.answer({ ...ref, questionId: question.questionId, optionId })
          : await api.revoke(ref);
      if (current !== sequence.current) {
        retry();
        return;
      }
      if (
        !next ||
        (next.task?.taskId === taskId &&
          (optionId === undefined || next.task.question?.questionId === question?.questionId))
      ) {
        throw new Error("No confirmation");
      }
      accept(next);
    } catch {
      if (sequence.current === current)
        setError("Change not confirmed. Refresh before trying again.");
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  return { snapshot, pending, error, submit, retry };
}
