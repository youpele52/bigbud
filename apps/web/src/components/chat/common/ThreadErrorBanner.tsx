import { memo } from "react";
import { ChatBanner } from "./ChatBanner";
import { useThreadNoticeDismissal } from "../../../stores/ui/threadNoticeDismissal.store";
import { isRemoteTargetErrorText } from "../../../lib/remoteTargetFailure";
import { useProviderFailureNotice } from "./ThreadErrorBanner.failure";
import type { ThreadId } from "@bigbud/contracts";
import { useThreadRemoteTarget } from "../../../hooks/useThreadRemoteTarget";
import { describeSshTargetNow } from "../../remote/SshTargetLine.target";
import { threadFailureCopy } from "./ThreadErrorBanner.logic";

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
  // The amber remote-target notice presents SSH auth/disconnect failures with Reconnect.
  if (!visibleError || isRemoteTargetErrorText(visibleError)) return null;
  // A remote workspace's failure names its host (display name) and never a raw target id.
  const host = remote ? describeSshTargetNow(remote.executionTargetId) : null;
  const copy = threadFailureCopy({ error: visibleError, remote, host });
  return (
    <ChatBanner
      variant="error"
      title={copy.title}
      description={
        <span className="line-clamp-3" title={copy.description}>
          {copy.description}
        </span>
      }
      dismissLabel="Dismiss error"
      onDismiss={failure.message ? failure.dismiss : dismiss}
    />
  );
});
