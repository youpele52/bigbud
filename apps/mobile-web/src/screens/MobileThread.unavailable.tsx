import { MobileStartupSplash } from "../components/shell/MobileStartupSplash";
import { describeRecoveryReason } from "../logic/mobileRecovery.types";
import { redactMobileText } from "../lib/mobileRedaction";
import type { MobileRecoveryState } from "../logic/mobileRecovery.types";
export function MobileThreadUnavailable({
  selectedThreadUnavailable,
  selectedThreadStatus,
  recoveryState,
  restart,
  threadQuery,
  threadError,
}: {
  selectedThreadUnavailable: boolean;
  selectedThreadStatus: MobileRecoveryState["selectedThreadStatus"];
  recoveryState: MobileRecoveryState;
  restart: () => void;
  threadQuery: { isPending: boolean; refetch: () => unknown };
  threadError: string | null;
}) {
  if (selectedThreadUnavailable) {
    return (
      <div className="grid gap-3 px-1 py-8">
        <p className="text-sm font-medium text-foreground">
          {selectedThreadStatus === "deleted" ? "Thread was deleted" : "Thread not found"}
        </p>
        <p className="text-sm text-muted-foreground">
          {selectedThreadStatus === "deleted"
            ? "This thread is no longer available on the desktop server."
            : "The selected thread is not available in this session."}
        </p>
      </div>
    );
  }
  if (
    (recoveryState.freshness === "unavailable" || recoveryState.freshness === "stale") &&
    recoveryState.reason !== null
  ) {
    return (
      <div className="grid gap-3 px-1 py-8">
        <p className="text-sm font-medium text-foreground">Unable to recover thread</p>
        <p className="text-sm text-muted-foreground">
          {describeRecoveryReason(recoveryState.reason)}
        </p>
        <button
          className="inline-flex min-h-11 items-center justify-center rounded-md border border-border px-3 text-sm"
          onClick={() => restart()}
          type="button"
        >
          Retry
        </button>
      </div>
    );
  }
  if (recoveryState.freshness === "refreshing" || threadQuery.isPending) {
    return <MobileStartupSplash className="min-h-[calc(100dvh-5rem)]" />;
  }
  if (threadError) {
    return (
      <div className="grid gap-3 px-1 py-8">
        <p className="text-sm font-medium text-foreground">Unable to load thread</p>
        <p className="text-sm text-muted-foreground">{redactMobileText(threadError)}</p>
        <button
          className="inline-flex min-h-11 items-center justify-center rounded-md border border-border px-3 text-sm"
          onClick={() => void threadQuery.refetch()}
          type="button"
        >
          Retry
        </button>
      </div>
    );
  }
  return <p className="px-1 py-8 text-sm text-muted-foreground">Thread not found.</p>;
}
