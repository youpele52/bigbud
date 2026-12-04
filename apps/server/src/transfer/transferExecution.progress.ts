import type { TransferActiveFile } from "@bigbud/contracts/transfer/transfer.schema.ts";
import type { TransferProgressSample } from "./transferProgress.ts";

export function sample(
  current: {
    readonly bytes: number;
    readonly matched: number;
    readonly filesDone: number;
    readonly filesTotal: number;
    readonly bytesTotal: number;
  },
  activeFiles: ReadonlyArray<TransferActiveFile>,
): TransferProgressSample {
  return {
    bytesDone: current.bytes,
    bytesTotal: current.bytesTotal,
    filesDone: current.filesDone,
    filesTotal: current.filesTotal,
    savedByDelta: current.matched,
    activeFiles,
    now: Date.now(),
  };
}
