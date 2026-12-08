import { isRemoteExecutionTargetId } from "../components/sidebar/Sidebar.remoteWorkspaces.logic";
import { toastManager } from "../components/ui/toast";
import {
  areDisconnectedTargetsLoaded,
  isExecutionTargetDisconnected,
  useRemoteAccessStore,
} from "../stores/remoteAccess/remoteAccess.store";
import {
  formatRemoteExecutionToastTitle,
  readRemoteExecutionCheck,
  showRemoteExecutionFailureToast,
  startRemoteExecutionCheck,
} from "./useRemoteExecutionAccessGate.checks";
import { blockDisconnectedRemoteExecutionTarget } from "./useRemoteExecutionAccessGate.connection";
import {
  isRemoteExecutionAuthPendingFor,
  openRemoteExecutionAuthDialog,
  type EnsureRemoteExecutionTargetAccessInput,
} from "./useRemoteExecutionAccessGate.access";
import {
  REMOTE_EXECUTION_FOREGROUND_TIMEOUT_MS,
  resolveRemoteExecutionFailureStatus,
} from "./useRemoteExecutionAccessGate.shared";
import { verifyRemoteExecutionTarget } from "./useRemoteExecutionAccessGate.verification";

export type BeginVerifiedRemoteExecutionTargetAccessInput = Omit<
  EnsureRemoteExecutionTargetAccessInput,
  "onVerified"
> & {
  readonly onVerified: () => Promise<void> | void;
};

function waitForDisconnectedTargetsLoaded(): Promise<boolean> {
  if (areDisconnectedTargetsLoaded()) return Promise.resolve(true);
  return new Promise((resolve) => {
    const finish = (loaded: boolean) => {
      unsubscribe();
      window.clearTimeout(timeout);
      resolve(loaded);
    };
    const unsubscribe = useRemoteAccessStore.subscribe((state) => {
      if (state.disconnectedTargetsLoaded) finish(true);
    });
    const timeout = window.setTimeout(() => finish(false), REMOTE_EXECUTION_FOREGROUND_TIMEOUT_MS);
  });
}

/** Runs a remote action only after the target has been verified in this request. */
export async function beginVerifiedRemoteExecutionTargetAccess(
  input: BeginVerifiedRemoteExecutionTargetAccessInput,
): Promise<boolean> {
  const continueOnce = (() => {
    let continued = false;
    return async () => {
      if (continued) return;
      continued = true;
      await input.onVerified();
    };
  })();
  const accessInput: BeginVerifiedRemoteExecutionTargetAccessInput = {
    ...input,
    onVerified: continueOnce,
  };

  if (!input.executionTargetId || !isRemoteExecutionTargetId(input.executionTargetId)) {
    await continueOnce();
    return true;
  }
  const executionTargetId = input.executionTargetId;

  if (!(await waitForDisconnectedTargetsLoaded())) {
    showRemoteExecutionFailureToast({
      executionTargetId,
      check: resolveRemoteExecutionFailureStatus("Connection status is not available yet."),
      retry: () => {
        void beginVerifiedRemoteExecutionTargetAccess(accessInput);
      },
    });
    return false;
  }
  if (isExecutionTargetDisconnected(executionTargetId)) {
    blockDisconnectedRemoteExecutionTarget({
      executionTargetId,
      onConnected: () => beginVerifiedRemoteExecutionTargetAccess(accessInput),
    });
    return false;
  }

  const activeCheck = startRemoteExecutionCheck({
    executionTargetId,
    ...(input.cwd ? { cwd: input.cwd } : {}),
    ...(input.unavailableTitle ? { unavailableTitle: input.unavailableTitle } : {}),
    verify: verifyRemoteExecutionTarget,
  });
  let progressToast: ReturnType<typeof toastManager.add> | undefined;
  const progressTimer = window.setTimeout(() => {
    progressToast = toastManager.add({
      type: "loading",
      title: formatRemoteExecutionToastTitle("Checking remote workspace", executionTargetId),
      timeout: 0,
    });
  }, REMOTE_EXECUTION_FOREGROUND_TIMEOUT_MS);
  try {
    await activeCheck.promise;
  } finally {
    window.clearTimeout(progressTimer);
    if (progressToast !== undefined) toastManager.close(progressToast);
  }
  const check = readRemoteExecutionCheck(executionTargetId);

  if (check?.status === "verified") {
    await continueOnce();
    return true;
  }

  if (check?.status === "auth_required" && check.authMode !== null && check.promptLabel !== null) {
    const opened = openRemoteExecutionAuthDialog({
      executionTargetId,
      ...(input.cwd ? { cwd: input.cwd } : {}),
      onVerified: continueOnce,
      ...(input.unavailableTitle ? { unavailableTitle: input.unavailableTitle } : {}),
      authMode: check.authMode,
      promptLabel: check.promptLabel,
      promptDetails: check.details ?? null,
    });
    if (!opened && !isRemoteExecutionAuthPendingFor(executionTargetId)) {
      toastManager.add({
        type: "warning",
        title: "Another remote authentication request is already pending.",
      });
    }
    return false;
  }

  if (
    blockDisconnectedRemoteExecutionTarget({
      executionTargetId,
      onConnected: () => beginVerifiedRemoteExecutionTargetAccess(accessInput),
    })
  ) {
    return false;
  }

  showRemoteExecutionFailureToast({
    executionTargetId,
    ...(input.unavailableTitle ? { unavailableTitle: input.unavailableTitle } : {}),
    check:
      check ?? resolveRemoteExecutionFailureStatus("Failed to reconnect to the remote workspace."),
    retry: () => {
      void beginVerifiedRemoteExecutionTargetAccess(accessInput);
    },
  });
  return false;
}
