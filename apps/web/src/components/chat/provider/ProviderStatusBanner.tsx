import { PROVIDER_DISPLAY_NAMES, type ServerProvider } from "@bigbud/contracts";
import { memo, useEffect, useSyncExternalStore } from "react";
import { ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import {
  isIsolationProvider,
  isolationChoice,
  restoreIsolationChoice,
  subscribeIsolation,
} from "../view/ChatView.workspaceIsolation";
import { readNativeApi } from "../../../rpc/nativeApi";
import { isBoundBackendWindow } from "../../../rpc/backendScope.state";
import { ChatBanner } from "../common/ChatBanner";
import { useThreadNoticeDismissal } from "../../../stores/ui/threadNoticeDismissal.store";
import { withoutDismissedRetainedHistoryAdvisory } from "./ProviderStatusBanner.advisory";
import { useRetainedHistoryAdvisory } from "./useRetainedHistoryAdvisory";

export const ProviderStatusBanner = memo(function ProviderStatusBanner({
  status,
  threadId = "provider-status",
}: {
  status: ServerProvider | null;
  threadId?: string;
}) {
  const { dismissed, dismiss } = useThreadNoticeDismissal(threadId, "provider-status", [
    status?.provider,
  ]);
  const id = ThreadId.make(threadId);
  const isolated = useSyncExternalStore(subscribeIsolation, () => isolationChoice(id));
  const loginProvider =
    status?.auth.status === "unauthenticated" && isIsolationProvider(status.provider)
      ? status.provider
      : undefined;
  useEffect(() => {
    if (!loginProvider || isolated || threadId === "provider-status" || !window.desktopBridge)
      return;
    void restoreIsolationChoice(id, loginProvider, readNativeApi()?.orchestration.workspaceAccess);
  }, [id, isolated, loginProvider, threadId]);
  const advisoryDismissed = useRetainedHistoryAdvisory();
  const visibleStatus = withoutDismissedRetainedHistoryAdvisory(status, advisoryDismissed);

  if (
    !visibleStatus ||
    (isolated?.confirmed && isolated.provider === loginProvider && !visibleStatus.recovery) ||
    visibleStatus.status === "ready" ||
    visibleStatus.status === "disabled" ||
    dismissed
  ) {
    return null;
  }

  const providerLabel = PROVIDER_DISPLAY_NAMES[visibleStatus.provider] ?? visibleStatus.provider;
  const defaultMessage =
    visibleStatus.status === "error"
      ? `${providerLabel} provider is unavailable.`
      : `${providerLabel} provider has limited availability.`;
  const recovering = visibleStatus.recovery?.status === "retrying";
  const title = `${providerLabel} provider ${recovering ? "reconnecting" : visibleStatus.status === "error" ? "unavailable" : "needs attention"}${isBoundBackendWindow() ? " on this server" : ""}`;
  const variant = recovering ? "loading" : visibleStatus.status === "error" ? "error" : "warning";
  return (
    <ChatBanner
      variant={variant}
      role={recovering ? "status" : "alert"}
      title={title}
      description={
        <span className="line-clamp-3" title={visibleStatus.message ?? defaultMessage}>
          {visibleStatus.message ?? defaultMessage}
        </span>
      }
      dismissLabel="Dismiss provider status"
      onDismiss={dismiss}
    />
  );
});
