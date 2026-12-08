import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from "react";

import { presentSshErrorMessage } from "../remote/SshSignIn.logic";
import { describeSshTargetNow } from "../remote/SshTargetLine.target";
import { toastManager } from "../ui/toast";
import type {
  SshErrorDetails,
  SshErrorInfo,
} from "@bigbud/contracts/server/server.sshErrorDetails";
import { cancelSshHostTrust, submitSshAuthentication } from "../../lib/ssh.auth";
import { readSshErrorInfo } from "../../lib/ssh.errorInfo";
import {
  getSshAuthPrompt,
  getSshAuthFailureToastTitle,
  sshAuthModeNeedsSecret,
  type SshAuthMode,
} from "../../lib/ssh";
import {
  createRemoteWorkspaceExecutionTargetId,
  type RemoteWorkspaceDraft,
} from "./Sidebar.remoteWorkspaces.logic";

export type RemoteWorkspaceUnlockMode = SshAuthMode;

/**
 * Host-trust / key-passphrase / password prompt for the remote workspace dialog. A request may carry a
 * continuation (e.g. retry folder browsing) that runs after unlocking instead of the default.
 */
export function useRemoteWorkspaceUnlock({
  draft,
  setDialogError,
}: {
  draft: RemoteWorkspaceDraft;
  setDialogError: Dispatch<SetStateAction<string | null>>;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const [mode, setMode] = useState<RemoteWorkspaceUnlockMode | null>(null);
  const [keyPath, setKeyPath] = useState("");
  const [details, setDetails] = useState<SshErrorDetails | null>(null);
  const [passphrase, setPassphrase] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isUnlocking, setIsUnlocking] = useState(false);
  const continuationRef = useRef<(() => void) | null>(null);

  /** Hides the prompt and forgets any pending continuation. */
  const dismiss = useCallback(() => {
    continuationRef.current = null;
    setIsOpen(false);
    setMode(null);
    setKeyPath("");
    setDetails(null);
    setPassphrase("");
    setError(null);
  }, []);

  const reset = useCallback(() => {
    dismiss();
    setIsUnlocking(false);
  }, [dismiss]);

  /**
   * Opens the prompt when the failure (its structured `info` first, else `errorMessage`) is an
   * SSH lock error; returns whether it did.
   */
  const request = useCallback(
    (errorMessage: string, continuation?: () => void, info?: SshErrorInfo | null) => {
      const prompt = getSshAuthPrompt(errorMessage, info);
      if (!prompt) return false;
      continuationRef.current = continuation ?? null;
      setDialogError(null);
      setMode(prompt.mode);
      setKeyPath(prompt.label);
      setDetails(prompt.details);
      setPassphrase("");
      setError(null);
      setIsOpen(true);
      return true;
    },
    [setDialogError],
  );

  /**
   * The keyboard-interactive login was refused because the host key must be confirmed first:
   * the prompt switches to host trust and keeps the pending continuation. Returns whether it did.
   */
  const requireHostTrust = useCallback(
    (cause: unknown) => {
      const message = cause instanceof Error ? cause.message : "";
      return request(message, continuationRef.current ?? undefined, readSshErrorInfo(cause));
    },
    [request],
  );

  const close = useCallback(() => {
    if (isUnlocking) return;
    cancelSshHostTrust({
      executionTargetId: createRemoteWorkspaceExecutionTargetId(draft),
      mode,
      promptLabel: keyPath,
      promptDetails: details,
    });
    dismiss();
  }, [details, dismiss, draft, isUnlocking, keyPath, mode]);

  /**
   * Unlocks, then runs the request's continuation or `afterUnlock` (verify and save).
   * `authenticated`: a keyboard-interactive login (U26) already unlocked the target.
   */
  const submit = useCallback(
    async (afterUnlock: () => Promise<void>, authenticated = false) => {
      const secret = passphrase.trim();
      if (!authenticated && sshAuthModeNeedsSecret(mode) && secret.length === 0) {
        setError(mode === "password" ? "Enter the SSH password." : "Enter the SSH key passphrase.");
        return;
      }

      if (!mode) {
        setError("SSH authentication context was lost. Retry the connection.");
        return;
      }

      setIsUnlocking(true);
      setError(null);
      try {
        const executionTargetId = createRemoteWorkspaceExecutionTargetId(draft);
        if (!authenticated)
          await submitSshAuthentication({
            executionTargetId,
            mode,
            promptLabel: keyPath,
            promptDetails: details,
            secret,
          });
        const continuation = continuationRef.current;
        setIsOpen(false);
        setMode(null);
        setPassphrase("");
        setKeyPath("");
        setDetails(null);
        continuationRef.current = null;

        if (continuation) {
          continuation();
          return;
        }
        await afterUnlock();
      } catch (unlockError) {
        const errorMessage =
          unlockError instanceof Error
            ? unlockError.message
            : mode === "password"
              ? "Failed to unlock the SSH password session."
              : "Failed to unlock the SSH key.";
        const info = readSshErrorInfo(unlockError);
        const nextPrompt = getSshAuthPrompt(errorMessage, info);
        if (
          nextPrompt &&
          (nextPrompt.mode !== mode || nextPrompt.label !== keyPath) &&
          request(errorMessage, continuationRef.current ?? undefined, info)
        )
          return;
        setError(errorMessage);
        if (mode) {
          const executionTargetId = createRemoteWorkspaceExecutionTargetId(draft);
          toastManager.add({
            type: "error",
            title: getSshAuthFailureToastTitle(mode),
            description: presentSshErrorMessage(
              errorMessage,
              describeSshTargetNow(executionTargetId),
              executionTargetId,
            ),
          });
        }
      } finally {
        setIsUnlocking(false);
      }
    },
    [details, draft, keyPath, mode, passphrase, request],
  );

  return {
    isOpen,
    mode,
    keyPath,
    details,
    passphrase,
    setPassphrase,
    error,
    isUnlocking,
    request,
    requireHostTrust,
    close,
    dismiss,
    reset,
    submit,
  };
}
