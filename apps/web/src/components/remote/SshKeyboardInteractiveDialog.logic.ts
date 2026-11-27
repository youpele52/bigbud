import type {
  ServerSshKeyboardInteractiveResult,
  SshKeyboardInteractivePrompt,
} from "@bigbud/contracts/server/server.sshKeyboardInteractive";
import { useCallback, useEffect, useRef, useState } from "react";

import { readNativeApi } from "../../rpc/nativeApi";

/** Reasons after which the same login cannot continue; a new one is begun when allowed. */
const RESTARTABLE = new Set(["rejected", "expired"]);

function failure(error: unknown): { message: string; reason: string | undefined } {
  const reason = (error as { readonly reason?: unknown } | undefined)?.reason;
  return {
    message: error instanceof Error && error.message ? error.message : "SSH login failed.",
    reason: typeof reason === "string" ? reason : undefined,
  };
}

/**
 * U26 keyboard-interactive login for one target: begins when opened, relays each server prompt,
 * sends each answer once and calls `onUnlocked` when the owner's master is ready. The answer
 * field is cleared after every submit; nothing is kept after the dialog closes.
 */
export function useSshKeyboardInteractiveLogin(input: {
  readonly open: boolean;
  readonly executionTargetId: string | null;
  readonly onUnlocked: () => Promise<void>;
}) {
  const { open, executionTargetId, onUnlocked } = input;
  const [prompt, setPrompt] = useState<SshKeyboardInteractivePrompt | null>(null);
  const [answer, setAnswer] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [finished, setFinished] = useState(false);
  const generation = useRef(0);
  // The caller's callback may change identity on every render; the login must not restart.
  const unlocked = useRef(onUnlocked);
  unlocked.current = onUnlocked;

  const apply = useCallback(async (result: ServerSshKeyboardInteractiveResult) => {
    if (result.status === "prompt") setPrompt(result.prompt);
    else if (result.status === "unlocked") {
      setPrompt(null);
      await unlocked.current();
    }
  }, []);

  const run = useCallback(
    async (step: () => Promise<ServerSshKeyboardInteractiveResult>, restart: boolean) => {
      const api = readNativeApi();
      if (!api || !executionTargetId) return;
      const current = generation.current;
      setBusy(true);
      try {
        const result = await step();
        if (current === generation.current) await apply(result);
      } catch (cause) {
        if (current !== generation.current) return;
        const { message, reason } = failure(cause);
        setError(message);
        setPrompt(null);
        if (restart && reason !== undefined && RESTARTABLE.has(reason)) {
          const next = await api.server
            .sshKeyboardInteractive({ executionTargetId, action: "begin" })
            .catch((again: unknown) => {
              setError(failure(again).message);
              return null;
            });
          if (next && current === generation.current) await apply(next);
        } else setFinished(true);
      } finally {
        if (current === generation.current) setBusy(false);
      }
    },
    [apply, executionTargetId],
  );

  useEffect(() => {
    generation.current += 1;
    setPrompt(null);
    setAnswer("");
    setError(null);
    setFinished(false);
    const api = readNativeApi();
    if (!open || !api || !executionTargetId) return;
    void run(
      () => api.server.sshKeyboardInteractive({ executionTargetId, action: "begin" }),
      false,
    );
  }, [open, executionTargetId, run]);

  const submit = useCallback(() => {
    const api = readNativeApi();
    if (!api || !executionTargetId || !prompt || busy) return;
    const value = answer;
    setAnswer("");
    setError(null);
    void run(
      () =>
        api.server.sshKeyboardInteractive({
          executionTargetId,
          action: "answer",
          round: prompt.round,
          answer: value,
        }),
      true,
    );
  }, [answer, busy, executionTargetId, prompt, run]);

  const cancel = useCallback(() => {
    generation.current += 1;
    const api = readNativeApi();
    if (api && executionTargetId)
      void api.server
        .sshKeyboardInteractive({ executionTargetId, action: "cancel" })
        .catch(() => undefined);
  }, [executionTargetId]);

  return { prompt, answer, setAnswer, error, busy, finished, submit, cancel };
}
