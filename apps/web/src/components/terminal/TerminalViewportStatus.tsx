import { useEffect, useMemo, useRef } from "react";
import type { ThreadId } from "@bigbud/contracts/core/baseSchemas";
import { TerminalLifecycleStatus } from "./TerminalLifecycleStatus";
import {
  TerminalViewportToasts,
  type TerminalViewportToastState,
} from "./TerminalViewportStatus.toasts";
import { useThreadRemoteTarget } from "../../hooks/useThreadRemoteTarget";
import { describeSshTargetNow } from "../remote/SshTargetLine.target";
import { formatSshTargetPhrase } from "../remote/SshTargetLine.logic";
import { presentSshErrorMessage } from "../remote/SshSignIn.logic";
import { splitSshErrorText } from "../remote/SshErrorDetails.logic";

/** Report terminal transitions without covering the prompt or terminal output. */
export function TerminalViewportStatus(
  input: TerminalViewportToastState & {
    threadId: ThreadId;
    terminalId: string;
    retryClose?: () => void;
  },
) {
  const toastsRef = useRef<TerminalViewportToasts | null>(null);
  useEffect(() => {
    const toasts = new TerminalViewportToasts(input.threadId);
    toastsRef.current = toasts;
    return () => {
      toasts.dispose();
      toastsRef.current = null;
    };
  }, [input.threadId, input.terminalId]);
  // An SSH workspace's terminal failure names its host (display name), never a raw id.
  const remote = useThreadRemoteTarget(input.threadId, undefined);
  const shown = useMemo(() => {
    if (!remote) return input;
    const host = describeSshTargetNow(remote.executionTargetId);
    // OpenSSH's own output moves from the headline to the toast's "Show details".
    const split = input.deliveryError
      ? splitSshErrorText(input.deliveryError, remote.executionTargetId)
      : null;
    return {
      ...input,
      hostName: host ? formatSshTargetPhrase(host) : remote.hostLabel,
      executionTargetId: remote.executionTargetId,
      ...(input.deliveryError
        ? {
            deliveryError: presentSshErrorMessage(
              split?.message ?? input.deliveryError,
              host,
              remote.executionTargetId,
            ),
            // The server's structured details win; text-only failures fall back to the split.
            deliveryErrorDetails: input.deliveryErrorDetails ?? split?.details ?? null,
          }
        : {}),
    };
  }, [input, remote]);
  useEffect(() => {
    toastsRef.current?.update(shown);
  }, [shown]);
  return (
    <TerminalLifecycleStatus
      threadId={input.threadId}
      terminalId={input.terminalId}
      retryClose={() => input.retryClose?.()}
      retryRestart={() => input.restartDelivery?.()}
    />
  );
}
