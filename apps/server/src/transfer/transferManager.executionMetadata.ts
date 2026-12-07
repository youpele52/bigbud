import type { TransferSnapshot } from "@bigbud/contracts/transfer/transfer.schema.ts";
import type { TransferExecutionRow } from "./transferJournal.ts";

export function makeTransferExecutionMetadata() {
  const metadata = new Map<
    string,
    {
      readonly direction: "upload" | "download";
      readonly kind?: "agent" | "directSsh" | "browserUpload";
      readonly executionTargetId?: string;
    }
  >();
  const expose = (snapshot: TransferSnapshot): TransferSnapshot => {
    const execution = metadata.get(snapshot.transferId);
    return execution ? { ...snapshot, ...execution } : snapshot;
  };
  const register = (
    row: Pick<
      TransferExecutionRow,
      "transferId" | "direction" | "kind" | "sourceTargetId" | "destinationTargetId"
    >,
  ) => {
    const executionTargetId =
      row.direction === "upload" ? row.destinationTargetId : row.sourceTargetId;
    metadata.set(row.transferId, {
      direction: row.direction,
      ...(row.kind === "browserDownload" ? {} : { kind: row.kind }),
      ...(executionTargetId ? { executionTargetId } : {}),
    });
  };
  return { expose, register };
}
