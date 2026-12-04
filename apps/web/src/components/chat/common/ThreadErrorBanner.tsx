import { memo } from "react";
import { ChatBanner } from "./ChatBanner";
import { useThreadNoticeDismissal } from "../../../stores/ui/threadNoticeDismissal.store";
import { isRemoteTargetErrorText } from "../../../lib/remoteTargetFailure";
import { useProviderFailureNotice } from "./ThreadErrorBanner.failure";
import type { ThreadId } from "@bigbud/contracts";
import { useThreadRemoteTarget } from "../../../hooks/useThreadRemoteTarget";
import { describeSshTargetNow } from "../../remote/SshTargetLine.target";
import { threadFailureCopy } from "./ThreadErrorBanner.logic";
import { SshErrorDetailsDisclosure } from "../../remote/SshErrorDetails";
import { splitSshErrorText } from "../../remote/SshErrorDetails.logic";
import { useThreadErrorSshDetails } from "./ThreadErrorBanner.sshDetails.store";

export const ThreadErrorBanner = memo(function ThreadErrorBanner({
  error,
  threadId,
  provider,
}: {
  error: string | null;
  threadId: string;
  provider?: string;
}) {
  const failure = useProviderFailureNotice(threadId);
  const remote = useThreadRemoteTarget(threadId as ThreadId, undefined);
  const { dismissed, dismiss } = useThreadNoticeDismissal(threadId, "error", [provider]);
  const visibleError =
    failure.message ?? (error !== failure.originalMessage && !dismissed ? error : null);
  const recordedDetails = useThreadErrorSshDetails(threadId, visibleError);
  // The amber remote-target notice presents SSH auth/disconnect failures with Reconnect.
  if (!visibleError || isRemoteTargetErrorText(visibleError)) return null;
  // A remote workspace's failure names its host (display name) and never a raw target id;
  // OpenSSH's own output moves from the headline to a collapsed "Details".
  const host = remote ? describeSshTargetNow(remote.executionTargetId) : null;
  const split = splitSshErrorText(visibleError, remote?.executionTargetId);
  // The server's structured details for this error win over the text split.
  const details = recordedDetails ?? split?.details ?? null;
  const copy = threadFailureCopy({ error: split?.message ?? visibleError, remote, host });
  return (
    <ChatBanner
      variant="error"
      title={copy.title}
      description={
        <>
          <span className="line-clamp-3" title={copy.description}>
            {copy.description}
          </span>
          {details ? (
            <SshErrorDetailsDisclosure
              details={details}
              executionTargetId={remote?.executionTargetId ?? null}
              className="mt-0"
            />
          ) : null}
        </>
      }
      dismissLabel="Dismiss error"
      onDismiss={failure.message ? failure.dismiss : dismiss}
    />
  );
});
