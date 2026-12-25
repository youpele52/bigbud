import { useCallback, useEffect, useRef, useState } from "react";
import type { ThreadId } from "@bigbud/contracts/core/baseSchemas";
import { readNativeApi } from "~/rpc/nativeApi";
import type { WorkspaceAccessApi, WorkspaceAccessSnapshot } from "~/rpc/workspaceAccess";

/** Quiet retries before a failed check is reported; a busy server usually answers one of them. */
const CHECK_RETRY_DELAYS_MS = [1_000, 3_000];
/** While a failure is shown, keep checking so access recovers without the user's help. */
const ERROR_RECHECK_MS = 30_000;

/** What an answer (with a question) or a revocation (without one) should have settled. */
interface AccessChange {
  readonly taskId: string;
  readonly questionId?: string | undefined;
}

/**
 * `check`: access could not be read; the next successful check clears it. `manual` marks a check
 * the user asked for: while it runs, and once it failed.
 * `change`: an answer or revocation was not confirmed. It stays until the user checks again or an
 * update shows the change took effect, so a background check cannot hide it.
 */
export type WorkspaceAccessError =
  | { readonly kind: "check"; readonly manual?: "checking" | "failed" }
  | { readonly kind: "change"; readonly change: AccessChange };

function isUnsettled(snapshot: WorkspaceAccessSnapshot | null, change: AccessChange) {
  const task = snapshot?.task;
  return (
    task?.taskId === change.taskId &&
    (change.questionId === undefined || task.question?.questionId === change.questionId)
  );
}

/** Keeps the shown error's identity, so repeated background failures do not replay its toast. */
function afterFailedCheck(shown: WorkspaceAccessError | null): WorkspaceAccessError {
  if (!shown) return { kind: "check" };
  if (shown.kind === "check" && shown.manual === "checking") {
    return { kind: "check", manual: "failed" };
  }
  return shown;
}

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
  const [error, setError] = useState<WorkspaceAccessError | null>(null);
  const busy = useRef(false);
  const sequence = useRef(0);
  const retryTimer = useRef<number | undefined>(undefined);
  const currentThread = useRef<ThreadId | null>(null);
  const [refresh, setRefresh] = useState(0);
  const recheck = useCallback(() => setRefresh((value) => value + 1), []);
  /** The user's own check: it acknowledges a failed change and reports its own failure. */
  const retry = useCallback(() => {
    setError({ kind: "check", manual: "checking" });
    recheck();
  }, [recheck]);

  const accept = useCallback(
    (next: WorkspaceAccessSnapshot | null) => {
      if (next && (next.threadId !== threadId || (next.task && next.task.threadId !== threadId))) {
        throw new Error("Workspace access belongs to another thread.");
      }
      setSnapshot(next);
      setError((shown) =>
        shown?.kind === "change" && isUnsettled(next, shown.change) ? shown : null,
      );
    },
    [threadId],
  );

  useEffect(() => {
    currentThread.current = threadId;
    return () => {
      currentThread.current = null;
    };
  }, [threadId]);

  useEffect(() => {
    if (!api || connecting) return;
    let active = true;
    const load = (failures = 0) => {
      window.clearTimeout(retryTimer.current);
      if (!active) return;
      const current = ++sequence.current;
      void api
        .get({ threadId })
        .then((next) => {
          if (active && sequence.current === current) accept(next);
        })
        .catch(() => {
          if (!active || sequence.current !== current) return;
          const delay = CHECK_RETRY_DELAYS_MS[failures];
          if (delay === undefined) setError(afterFailedCheck);
          else retryTimer.current = window.setTimeout(() => load(failures + 1), delay);
        });
    };
    const unsubscribe = api.subscribe({ threadId }, () => load());
    load();
    return () => {
      active = false;
      window.clearTimeout(retryTimer.current);
      unsubscribe();
    };
  }, [accept, api, threadId, connecting, refresh]);

  useEffect(() => {
    if (!error || connecting) return;
    const timer = window.setTimeout(recheck, ERROR_RECHECK_MS);
    return () => window.clearTimeout(timer);
    // `refresh` re-arms the timer after each recheck, since a repeated failure keeps `error`.
  }, [connecting, error, recheck, refresh]);

  async function submit(optionId?: string) {
    const task = snapshot?.task;
    if (!api || connecting || busy.current || error || !task) return;
    const { taskId, revision, question } = task;
    const ref = { threadId, taskId, revision };
    if (optionId !== undefined && !question) return;
    const change: AccessChange = {
      taskId,
      questionId: optionId === undefined ? undefined : question?.questionId,
    };
    busy.current = true;
    setPending(true);
    // The change's own outcome replaces any check still running or waiting to be retried.
    window.clearTimeout(retryTimer.current);
    const current = ++sequence.current;
    try {
      const next =
        optionId !== undefined && question
          ? await api.answer({ ...ref, questionId: question.questionId, optionId })
          : await api.revoke(ref);
      if (!next || isUnsettled(next, change)) throw new Error("No confirmation");
      // A newer check started meanwhile: read again rather than overwrite its data.
      if (current === sequence.current) accept(next);
      else recheck();
    } catch {
      // Report it even if a newer check started meanwhile; only another thread makes it moot.
      if (currentThread.current === threadId) setError({ kind: "change", change });
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  return { snapshot, pending, error, submit, retry };
}
