import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from "react";

import { presentSshErrorMessage } from "../remote/SshSignIn.logic";
import { describeSshTargetNow } from "../remote/SshTargetLine.target";
import { toastManager } from "../ui/toast";
import { readNativeApi } from "../../rpc/nativeApi";
import { submitSshAuthentication } from "../../lib/ssh.auth";
import {
  getSshAuthPrompt,
  getSshAuthFailureToastTitle,
  getSshHostTrustChallenge,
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
    setPassphrase("");
    setError(null);
  }, []);

  const reset = useCallback(() => {
    dismiss();
    setIsUnlocking(false);
  }, [dismiss]);

  /** Opens the prompt when `errorMessage` is an SSH lock error; returns whether it did. */
  const request = useCallback(
    (errorMessage: string, continuation?: () => void) => {
      const prompt = getSshAuthPrompt(errorMessage);
      if (!prompt) return false;
      continuationRef.current = continuation ?? null;
      setDialogError(null);
      setMode(prompt.mode);
      setKeyPath(prompt.label);
      setPassphrase("");
      setError(null);
      setIsOpen(true);
      return true;
    },
    [setDialogError],
  );

  const close = useCallback(() => {
    if (isUnlocking) return;
    const challenge = mode === "host-trust" ? getSshHostTrustChallenge(keyPath) : null;
    if (challenge?.challengeId.startsWith("rust-dev-jump:")) {
      void readNativeApi()
        ?.server.trustSshHost({
          executionTargetId: createRemoteWorkspaceExecutionTargetId(draft),
          challengeId: challenge.challengeId,
          cancel: true,
        })
        .catch(() => undefined);
    }
    dismiss();
  }, [dismiss, draft, isUnlocking, keyPath, mode]);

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
          await submitSshAuthentication({ executionTargetId, mode, promptLabel: keyPath, secret });
        const continuation = continuationRef.current;
        setIsOpen(false);
        setMode(null);
        setPassphrase("");
        setKeyPath("");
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
        const nextPrompt = getSshAuthPrompt(errorMessage);
        if (
          nextPrompt &&
          (nextPrompt.mode !== mode || nextPrompt.label !== keyPath) &&
          request(errorMessage, continuationRef.current ?? undefined)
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
    [draft, keyPath, mode, passphrase, request],
  );

  return {
    isOpen,
    mode,
    keyPath,
    passphrase,
    setPassphrase,
    error,
    isUnlocking,
    request,
    close,
    dismiss,
    reset,
    submit,
  };
}
