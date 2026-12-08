import type {
  ServerSshKeyboardInteractiveResult,
  SshKeyboardInteractivePrompt,
} from "@bigbud/contracts/server/server.sshKeyboardInteractive";
import { useCallback, useEffect, useRef, useState } from "react";

import { readSshErrorInfo } from "../../lib/ssh.errorInfo";
import { readNativeApi } from "../../rpc/nativeApi";
import { isSshPasswordPrompt, type SshSignInSecretKind } from "./SshSignIn.logic";

/** Reasons after which the same login cannot continue; a new one is begun when allowed. */
const RESTARTABLE = new Set(["rejected", "expired"]);
/** Reasons that follow wrong answers (the server refused the login). */
const REFUSED = new Set(["rejected", "exhausted"]);

/**
 * A login step refused because the host key must be confirmed first (the owner reads the pin
 * before any password): the dialog cannot continue, its host shows the host-trust prompt.
 */
export function isSshHostTrustFailure(error: unknown): boolean {
  return readSshErrorInfo(error)?.authMode === "host-trust";
}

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
  /**
   * The login needs the host key confirmed first: the host switches to its trust prompt and
   * returns whether it did (a refusal shows as the login's own failure).
   */
  readonly onHostTrustRequired?: (error: unknown) => boolean;
}) {
  const { open, executionTargetId, onUnlocked } = input;
  const [prompt, setPrompt] = useState<SshKeyboardInteractivePrompt | null>(null);
  const [answer, setAnswer] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [finished, setFinished] = useState(false);
  const [failureReason, setFailureReason] = useState<string | undefined>(undefined);
  /** Prompts of the last refused login: its step count and what it asked for. */
  const [knownSteps, setKnownSteps] = useState<number | null>(null);
  const [refusedKind, setRefusedKind] = useState<SshSignInSecretKind>("answer");
  const pass = useRef({ maxRound: 0, allPassword: true });
  const generation = useRef(0);
  // The caller's callback may change identity on every render; the login must not restart.
  const unlocked = useRef(onUnlocked);
  unlocked.current = onUnlocked;
  const hostTrust = useRef(input.onHostTrustRequired);
  hostTrust.current = input.onHostTrustRequired;

  /** Hands a host-key refusal to the trust prompt; on success no stale login error is left. */
  const handOffHostTrust = useCallback((cause: unknown) => {
    if (!hostTrust.current || !isSshHostTrustFailure(cause) || !hostTrust.current(cause))
      return false;
    setPrompt(null);
    setError(null);
    setFailureReason(undefined);
    return true;
  }, []);

  const apply = useCallback(async (result: ServerSshKeyboardInteractiveResult) => {
    if (result.status === "prompt") {
      pass.current = {
        maxRound: Math.max(pass.current.maxRound, result.prompt.round),
        allPassword: pass.current.allPassword && isSshPasswordPrompt(result.prompt.prompt),
      };
      setPrompt(result.prompt);
    } else if (result.status === "unlocked") {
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
        // Retrying the login cannot help: the host key is confirmed in its own prompt.
        if (handOffHostTrust(cause)) return;
        const { message, reason } = failure(cause);
        setError(message);
        setFailureReason(reason);
        setPrompt(null);
        if (reason !== undefined && REFUSED.has(reason) && pass.current.maxRound > 0) {
          const refused = pass.current;
          setKnownSteps((steps) => Math.max(steps ?? 0, refused.maxRound));
          setRefusedKind(refused.allPassword ? "password" : "answer");
        }
        pass.current = { maxRound: 0, allPassword: true };
        if (restart && reason !== undefined && RESTARTABLE.has(reason)) {
          const next = await api.server
            .sshKeyboardInteractive({ executionTargetId, action: "begin" })
            .catch((again: unknown) => {
              if (handOffHostTrust(again)) return null;
              const next = failure(again);
              setError(next.message);
              setFailureReason(next.reason);
              return null;
            });
          if (next && current === generation.current) await apply(next);
        } else setFinished(true);
      } finally {
        if (current === generation.current) setBusy(false);
      }
    },
    [apply, executionTargetId, handOffHostTrust],
  );

  useEffect(() => {
    generation.current += 1;
    setPrompt(null);
    setAnswer("");
    setError(null);
    setFailureReason(undefined);
    setKnownSteps(null);
    setRefusedKind("answer");
    pass.current = { maxRound: 0, allPassword: true };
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
    setFailureReason(undefined);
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

  return {
    prompt,
    answer,
    setAnswer,
    error,
    failureReason,
    knownSteps,
    refusedKind,
    busy,
    finished,
    submit,
    cancel,
  };
}
