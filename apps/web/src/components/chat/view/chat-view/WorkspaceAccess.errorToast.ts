import type { ThreadId } from "@bigbud/contracts/core/baseSchemas";
import { useEffect } from "react";

import { toastManager } from "~/components/ui/toast";
import type { useWorkspaceAccess } from "./WorkspaceAccess.hooks";

/**
 * Reports a failed access check or change as a toast that can check again. Access controls stay
 * disabled until it is resolved, so the toast stays open until then as well.
 */
export function useWorkspaceAccessErrorToast(
  { error, retry }: Pick<ReturnType<typeof useWorkspaceAccess>, "error" | "retry">,
  threadId: ThreadId,
) {
  useEffect(() => {
    if (!error || (error.kind === "check" && error.manual === "checking")) return;
    const content: Omit<Parameters<typeof toastManager.add>[0], "actionProps"> =
      error.kind === "check"
        ? {
            type: "warning",
            title: "Couldn't check workspace access",
            description: "You can keep chatting. bigbud will check again shortly.",
            data: {
              persistUntilClosed: true,
              // Do not nag about a closed notice, unless the user asked for this check.
              ...(error.manual ? {} : { conditionKey: `workspace-access:${threadId}` }),
            },
          }
        : {
            type: "error",
            title: "Workspace access change not confirmed",
            description: "Check the current access before trying again.",
            data: { persistUntilClosed: true, hideCopyButton: true },
          };
    const id = toastManager.add({
      ...content,
      actionProps: {
        children: "Check again",
        // Starting the check replaces `error`, which closes this toast below.
        onClick: retry,
      },
    });
    return () => toastManager.close(id);
  }, [error, retry, threadId]);
}
