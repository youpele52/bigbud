import {
  TRANSFER_DIRECT_SSH_MAX_FILE_BYTES,
  TRANSFER_LARGE_FILE_BYTES,
} from "@bigbud/contracts/transfer/transfer.limits.ts";
import type { TransferSnapshot } from "@bigbud/contracts/transfer/transfer.schema.ts";
import { useEffect, useState } from "react";

import { readNativeApi } from "../../rpc/nativeApi";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";

const noticedTargets = new Set<string>();
const dismissedFailures = new Set<string>();

function isOversizeFailure(snapshot: TransferSnapshot) {
  return (
    snapshot.state === "failed" && /(?:larger than|exceeds) 256 MiB/i.test(snapshot.reason ?? "")
  );
}

export function TransferInstallOffer({
  snapshots,
}: {
  snapshots: ReadonlyArray<TransferSnapshot>;
}) {
  const [notice, setNotice] = useState<{ targetId: string; failureId?: string } | null>(null);

  useEffect(() => {
    const refusal = snapshots.find(
      (snapshot) =>
        snapshot.kind === "directSsh" &&
        snapshot.executionTargetId &&
        isOversizeFailure(snapshot) &&
        !dismissedFailures.has(snapshot.transferId),
    );
    if (refusal?.executionTargetId) {
      setNotice({ targetId: refusal.executionTargetId, failureId: refusal.transferId });
      return;
    }

    const largeJob = snapshots.find(
      (snapshot) =>
        snapshot.kind === "directSsh" &&
        snapshot.executionTargetId &&
        snapshot.bytesTotal > TRANSFER_LARGE_FILE_BYTES &&
        !noticedTargets.has(snapshot.executionTargetId),
    );
    if (largeJob?.executionTargetId) {
      noticedTargets.add(largeJob.executionTargetId);
      setNotice({ targetId: largeJob.executionTargetId });
    }
  }, [snapshots]);

  if (!notice) return null;
  const dismiss = () => {
    if (notice.failureId) dismissedFailures.add(notice.failureId);
    setNotice(null);
  };
  const install = async () => {
    try {
      const api = readNativeApi();
      if (!api) throw new Error("Native API not found.");
      const result = await api.server.installRemoteAgent({ executionTargetId: notice.targetId });
      if (result.outcome === "failed" || result.outcome === "uncertain") {
        throw new Error(result.message);
      }
      toastManager.add({
        type: result.outcome === "deferred" ? "warning" : "success",
        title: result.message,
      });
      dismiss();
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Unable to install the bigbud agent",
        description: error instanceof Error ? error.message : "The request could not be sent.",
      });
    }
  };

  return (
    <aside
      className="fixed bottom-4 right-4 z-50 w-[min(22rem,calc(100vw-2rem))] rounded-md border border-warning/50 bg-warning/10 p-2 text-sm shadow-lg"
      role="status"
    >
      <p>Install the bigbud agent on this host for faster, resumable transfers of any size</p>
      <div className="mt-2 flex justify-end gap-2">
        <Button size="xs" variant="ghost" onClick={dismiss}>
          Not now
        </Button>
        <Button size="xs" onClick={() => void install()}>
          Install
        </Button>
      </div>
    </aside>
  );
}

export const __transferInstallOfferTestUtils = {
  reset() {
    noticedTargets.clear();
    dismissedFailures.clear();
  },
  isOversizeFailure,
  maxBytes: TRANSFER_DIRECT_SSH_MAX_FILE_BYTES,
};
