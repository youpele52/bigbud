import { sshAuthModeNeedsSecret } from "../lib/ssh";
import { cancelSshHostTrust, submitSshAuthentication } from "../lib/ssh.auth";
import { readSshErrorInfo } from "../lib/ssh.errorInfo";
import { useRemoteAccessStore } from "../stores/remoteAccess/remoteAccess.store";
import {
  resolveRemoteExecutionCheckingStatus,
  resolveRemoteExecutionFailureStatus,
} from "./useRemoteExecutionAccessGate.shared";
import { showRemoteExecutionFailureToast } from "./useRemoteExecutionAccessGate.checks";
import { verifyRemoteExecutionTarget } from "./useRemoteExecutionAccessGate.verification";

/**
 * Continues the same pending action through host trust, then password/key authentication.
 * `authenticated` skips the secret step: a keyboard-interactive login already unlocked the target.
 */
export async function submitRemoteExecutionAuth(
  retry: () => void,
  authenticated = false,
): Promise<void> {
  const state = useRemoteAccessStore.getState();
  const { pendingAction, authMode, authPromptLabel, authPromptDetails } = state;
  const secret = state.authSecret.trim();
  if (!authenticated && sshAuthModeNeedsSecret(authMode) && secret.length === 0) {
    state.setAuthError(
      authMode === "password" ? "Enter the SSH password." : "Enter the SSH key passphrase.",
    );
    return;
  }
  if (!pendingAction || !authMode) {
    state.setAuthError("Remote access context was lost. Try opening the remote workspace again.");
    return;
  }
  state.setIsAuthenticating(true);
  state.setAuthError(null);
  try {
    const executionTargetId = pendingAction.executionTargetId;
    if (!authenticated)
      await submitSshAuthentication({
        executionTargetId,
        mode: authMode,
        promptLabel: authPromptLabel,
        promptDetails: authPromptDetails,
        secret,
      });
    if (!pendingAction.skipAgentVerification) {
      state.setExecutionTargetCheck(executionTargetId, resolveRemoteExecutionCheckingStatus());
      await verifyRemoteExecutionTarget({
        executionTargetId,
        ...(pendingAction.cwd ? { cwd: pendingAction.cwd } : {}),
      });
      state.markExecutionTargetVerified(executionTargetId);
    }
    state.clearAuthDialog();
    await pendingAction.onVerified();
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to authenticate the SSH connection.";
    const failure = resolveRemoteExecutionFailureStatus(message, readSshErrorInfo(error));
    state.setExecutionTargetCheck(pendingAction.executionTargetId, failure);
    if (failure.status === "auth_required" && failure.authMode && failure.promptLabel) {
      if (failure.authMode !== authMode || failure.promptLabel !== authPromptLabel) {
        state.setAuthPrompt(failure.authMode, failure.promptLabel, failure.details);
      } else state.setAuthError(message);
      return;
    }
    state.closeAuthDialog();
    showRemoteExecutionFailureToast({
      executionTargetId: pendingAction.executionTargetId,
      ...(pendingAction.unavailableTitle
        ? { unavailableTitle: pendingAction.unavailableTitle }
        : {}),
      check: failure,
      retry,
    });
  } finally {
    state.setIsAuthenticating(false);
  }
}

/**
 * A sign-in step (the keyboard-interactive login) refused because the host key must be confirmed
 * first: the same pending action switches to the host-trust prompt, whose approval continues
 * through `submitRemoteExecutionAuth` (verify, then the password prompt). Returns whether it did.
 */
export function switchRemoteExecutionAuthToHostTrust(error: unknown): boolean {
  const state = useRemoteAccessStore.getState();
  const info = readSshErrorInfo(error);
  if (!state.pendingAction || info?.authMode !== "host-trust") return false;
  const message = error instanceof Error ? error.message : "";
  const failure = resolveRemoteExecutionFailureStatus(message, info);
  if (failure.authMode !== "host-trust" || !failure.promptLabel) return false;
  state.setExecutionTargetCheck(state.pendingAction.executionTargetId, failure);
  state.setAuthPrompt(failure.authMode, failure.promptLabel, failure.details);
  return true;
}

/** The user dismissed the prompt: an open host-key challenge is given back to the owner. */
export function cancelRemoteExecutionHostTrust(): void {
  const { pendingAction, authMode, authPromptLabel, authPromptDetails } =
    useRemoteAccessStore.getState();
  const executionTargetId = pendingAction?.executionTargetId ?? authPromptDetails?.target;
  if (!executionTargetId) return;
  cancelSshHostTrust({
    executionTargetId,
    mode: authMode,
    promptLabel: authPromptLabel,
    promptDetails: authPromptDetails,
  });
}
