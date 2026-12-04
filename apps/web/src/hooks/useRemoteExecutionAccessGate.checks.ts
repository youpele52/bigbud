import {
  isSshUnreachableMessage,
  presentSshErrorMessage,
} from "../components/remote/SshSignIn.logic";
import { sshErrorDetailsToastAction } from "../components/remote/SshErrorDetailsDialog.store";
import { describeSshTargetNow, nameSshTargetNow } from "../components/remote/SshTargetLine.target";
import { toastManager } from "../components/ui/toast";
import type { RemoteExecutionCheckState } from "../stores/remoteAccess/remoteAccess.store";
import {
  isExecutionTargetDisconnected,
  REMOTE_EXECUTION_TARGET_DISCONNECTED_MESSAGE,
  useRemoteAccessStore,
} from "../stores/remoteAccess/remoteAccess.store";
import {
  REMOTE_EXECUTION_BACKGROUND_TOAST_INTERVAL_MS,
  resolveRemoteExecutionCheckingStatus,
  resolveRemoteExecutionFailureStatus,
  resolveRemoteExecutionVerifiedStatus,
} from "./useRemoteExecutionAccessGate.shared";
import { readSshErrorInfo } from "../lib/ssh.errorInfo";
import { blockDisconnectedRemoteExecutionTarget } from "./useRemoteExecutionAccessGate.connection";

/**
 * The toast text for a check. With the target, internal SSH target ids read as the target's
 * name, and an unreachable host reads "Can't reach user@host…" (which already says what to do).
 */
export function formatRemoteExecutionToastDescription(
  check: Pick<RemoteExecutionCheckState, "message" | "tip">,
  executionTargetId?: string,
) {
  if (executionTargetId === undefined)
    return check.tip ? `${check.message}\n${check.tip}` : check.message;
  const target = describeSshTargetNow(executionTargetId);
  const message = presentSshErrorMessage(check.message, target, executionTargetId);
  const tip = isSshUnreachableMessage(check.message) ? null : check.tip;
  return tip ? `${message}\n${tip}` : message;
}

/** A check toast's title naming its workspace: `Remote project unavailable: clawded (46.225.127.53)`. */
export function formatRemoteExecutionToastTitle(title: string, executionTargetId: string): string {
  const name = nameSshTargetNow(executionTargetId, null);
  return name ? `${title}: ${name}` : title;
}

type ActiveRemoteExecutionCheck = {
  readonly promise: Promise<void>;
  readonly unavailableTitle?: string;
  readonly retry: () => void;
  backgroundToastId: ReturnType<typeof toastManager.add> | null;
  backgroundToastIntervalId: number | null;
};

const activeRemoteExecutionChecks = new Map<string, ActiveRemoteExecutionCheck>();
const remoteExecutionFailureToastIds = new Map<string, ReturnType<typeof toastManager.add>>();

export function readRemoteExecutionCheck(
  executionTargetId: string,
): RemoteExecutionCheckState | undefined {
  return useRemoteAccessStore.getState().executionTargetChecks[executionTargetId];
}

function clearBackgroundRemoteExecutionToast(executionTargetId: string) {
  const active = activeRemoteExecutionChecks.get(executionTargetId);
  if (!active) {
    return;
  }
  if (active.backgroundToastIntervalId !== null) {
    window.clearInterval(active.backgroundToastIntervalId);
    active.backgroundToastIntervalId = null;
  }
  if (active.backgroundToastId !== null) {
    toastManager.close(active.backgroundToastId);
    active.backgroundToastId = null;
  }
}

export function ensureBackgroundRemoteExecutionToast(input: {
  readonly executionTargetId: string;
  readonly unavailableTitle?: string;
}) {
  const active = activeRemoteExecutionChecks.get(input.executionTargetId);
  const check = readRemoteExecutionCheck(input.executionTargetId);
  if (!active || !check || active.backgroundToastIntervalId !== null) {
    return;
  }

  const title = formatRemoteExecutionToastTitle(
    input.unavailableTitle ?? "Checking remote workspace",
    input.executionTargetId,
  );
  active.backgroundToastId = toastManager.add({
    type: "loading",
    title,
    description: formatRemoteExecutionToastDescription(check, input.executionTargetId),
    timeout: 0,
    data: {
      hideCopyButton: true,
    },
  });
  active.backgroundToastIntervalId = window.setInterval(() => {
    const nextCheck = readRemoteExecutionCheck(input.executionTargetId);
    if (!nextCheck || nextCheck.status !== "checking" || active.backgroundToastId === null) {
      return;
    }
    toastManager.update(active.backgroundToastId, {
      type: "loading",
      title,
      description: formatRemoteExecutionToastDescription(nextCheck, input.executionTargetId),
      timeout: 0,
      data: {
        hideCopyButton: true,
      },
    });
  }, REMOTE_EXECUTION_BACKGROUND_TOAST_INTERVAL_MS);
}

/** A toast's "Show details" for a check with structured specifics (target, raw SSH output). */
function detailsAction(
  title: string,
  description: string,
  check: Pick<RemoteExecutionCheckState, "details">,
  executionTargetId: string,
) {
  const action = sshErrorDetailsToastAction({
    title,
    message: description,
    details: check.details,
    executionTargetId,
  });
  return action ? { secondaryAction: action } : {};
}

export function showRemoteExecutionFailureToast(input: {
  readonly executionTargetId: string;
  readonly unavailableTitle?: string;
  readonly check: Pick<RemoteExecutionCheckState, "message" | "tip" | "details">;
  readonly retry: () => Promise<void> | void;
}) {
  const title = formatRemoteExecutionToastTitle(
    input.unavailableTitle ?? "Remote project unavailable",
    input.executionTargetId,
  );
  const description = formatRemoteExecutionToastDescription(input.check, input.executionTargetId);
  const toast = {
    type: "error" as const,
    title,
    description,
    // Actionable failure: show the whole reason and tip with Retry, never an inner scrollbar.
    data: {
      fitContent: true,
      ...detailsAction(title, description, input.check, input.executionTargetId),
    },
    actionProps: {
      children: "Retry",
      onClick: () => {
        const toastId = remoteExecutionFailureToastIds.get(input.executionTargetId);
        if (toastId !== undefined) {
          toastManager.close(toastId);
          remoteExecutionFailureToastIds.delete(input.executionTargetId);
        }
        void input.retry();
      },
    },
  };
  const existingToastId = remoteExecutionFailureToastIds.get(input.executionTargetId);
  if (existingToastId !== undefined) {
    toastManager.close(existingToastId);
  }
  const toastId = toastManager.add(toast);
  remoteExecutionFailureToastIds.set(input.executionTargetId, toastId);
}

/**
 * Opens the one sign-in dialog for a check that needs a password, passphrase or approval.
 * A sign-in already open (any target) is left alone: false, and the caller offers Sign in later.
 */
export function openBackgroundSignIn(
  executionTargetId: string,
  check: Pick<RemoteExecutionCheckState, "authMode" | "promptLabel" | "details">,
  unavailableTitle?: string,
): boolean {
  if (check.authMode === null || check.promptLabel === null) return false;
  return useRemoteAccessStore.getState().openAuthDialog({
    pendingAction: {
      executionTargetId,
      // Signing in re-verifies and marks the target ready; there is no action to resume.
      onVerified: () => undefined,
      ...(unavailableTitle ? { unavailableTitle } : {}),
    },
    authMode: check.authMode,
    promptLabel: check.promptLabel,
    promptDetails: check.details ?? null,
  });
}

function notifyRemoteExecutionCheckCompleted(executionTargetId: string) {
  const active = activeRemoteExecutionChecks.get(executionTargetId);
  const check = readRemoteExecutionCheck(executionTargetId);
  if (!active || !check) {
    return;
  }
  const shouldNotify =
    active.backgroundToastId !== null || active.backgroundToastIntervalId !== null;
  clearBackgroundRemoteExecutionToast(executionTargetId);
  if (!shouldNotify) {
    return;
  }

  if (check.status === "verified") {
    toastManager.add({
      type: "success",
      title: formatRemoteExecutionToastTitle("Remote project ready", executionTargetId),
      description: check.message,
    });
    return;
  }
  if (check.status === "auth_required") {
    // The check finished in the background and asks for a sign-in: open the sign-in itself
    // (password field and Sign in), never a read-only notice the user cannot act on.
    if (openBackgroundSignIn(executionTargetId, check, active.unavailableTitle)) return;
    const title = formatRemoteExecutionToastTitle(
      "Remote authentication required",
      executionTargetId,
    );
    const description = formatRemoteExecutionToastDescription(check, executionTargetId);
    toastManager.add({
      type: "warning",
      title,
      description,
      ...(check.authMode !== null && check.promptLabel !== null
        ? {
            actionProps: {
              children: "Sign in",
              onClick: () =>
                void openBackgroundSignIn(executionTargetId, check, active.unavailableTitle),
            },
          }
        : { data: detailsAction(title, description, check, executionTargetId) }),
    });
    return;
  }
  if (check.status === "error") {
    // A disconnected target offers Connect (which re-runs the check), not Retry.
    if (blockDisconnectedRemoteExecutionTarget({ executionTargetId, onConnected: active.retry })) {
      return;
    }
    showRemoteExecutionFailureToast({
      executionTargetId,
      ...(active.unavailableTitle ? { unavailableTitle: active.unavailableTitle } : {}),
      check,
      retry: active.retry,
    });
  }
}

export function startRemoteExecutionCheck(input: {
  readonly executionTargetId: string;
  readonly cwd?: string;
  readonly unavailableTitle?: string;
  readonly verify: (input: {
    readonly executionTargetId: string;
    readonly cwd?: string;
  }) => Promise<void>;
}) {
  const existing = activeRemoteExecutionChecks.get(input.executionTargetId);
  if (existing) {
    return existing;
  }

  useRemoteAccessStore
    .getState()
    .setExecutionTargetCheck(input.executionTargetId, resolveRemoteExecutionCheckingStatus());

  const active: ActiveRemoteExecutionCheck = {
    backgroundToastId: null,
    backgroundToastIntervalId: null,
    retry: () => {
      startRemoteExecutionCheck(input);
    },
    promise: (async () => {
      try {
        await input.verify({
          executionTargetId: input.executionTargetId,
          ...(input.cwd ? { cwd: input.cwd } : {}),
        });
        // A check that finishes after the user disconnected must not re-mark the target verified.
        if (isExecutionTargetDisconnected(input.executionTargetId)) {
          throw new Error(REMOTE_EXECUTION_TARGET_DISCONNECTED_MESSAGE);
        }
        useRemoteAccessStore
          .getState()
          .setExecutionTargetCheck(input.executionTargetId, resolveRemoteExecutionVerifiedStatus());
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : "Failed to reconnect to the remote workspace.";
        const info = readSshErrorInfo(error);
        const store = useRemoteAccessStore.getState();
        // The server (or its SSH owner) still holds a user Disconnect: only Connect reopens it.
        if (info?.reason === "disconnected") {
          store.markExecutionTargetDisconnected(input.executionTargetId);
          store.clearExecutionTargetVerified(input.executionTargetId);
        }
        store.setExecutionTargetCheck(
          input.executionTargetId,
          resolveRemoteExecutionFailureStatus(errorMessage, info),
        );
      } finally {
        notifyRemoteExecutionCheckCompleted(input.executionTargetId);
        activeRemoteExecutionChecks.delete(input.executionTargetId);
      }
    })(),
    ...(input.unavailableTitle ? { unavailableTitle: input.unavailableTitle } : {}),
  };
  activeRemoteExecutionChecks.set(input.executionTargetId, active);
  return active;
}
