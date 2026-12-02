import type { TransferActiveFile } from "@bigbud/contracts/transfer/transfer.schema.ts";
import { TRANSFER_MAX_FILES_IN_FLIGHT } from "@bigbud/contracts/transfer/transfer.limits.ts";
import type { TransferEntry } from "../remote-agent/remoteAgentProtocol.transfer.ts";

const settled = new Set<TransferActiveFile["state"]>(["done", "warning", "failed"]);

export class TransferExecutionActiveFiles {
  private readonly files = new Map<number, TransferActiveFile>();

  constructor(initial: ReadonlyArray<TransferActiveFile> = []) {
    for (const file of initial.slice(-TRANSFER_MAX_FILES_IN_FLIGHT)) {
      this.files.set(file.index, file);
    }
  }

  start(index: number, entry: TransferEntry, resumeFrom: number): void {
    const previous = this.files.get(index);
    while (this.files.size >= TRANSFER_MAX_FILES_IN_FLIGHT && !this.files.has(index)) {
      const completed = [...this.files.values()].find((file) => settled.has(file.state));
      this.files.delete(completed?.index ?? this.files.keys().next().value!);
    }
    this.files.set(index, {
      index,
      relativePath: Buffer.from(entry.relativePath).toString("utf8"),
      bytesDone: Math.min(entry.size, Math.max(0, resumeFrom)),
      bytesTotal: entry.size,
      savedByDelta: previous?.savedByDelta ?? 0,
      state: "transferring",
    });
  }

  progress(index: number, literalBytes: number, matchedBytes: number): void {
    const current = this.files.get(index);
    if (!current) return;
    this.files.set(index, {
      ...current,
      bytesDone: Math.min(current.bytesTotal, current.bytesDone + literalBytes + matchedBytes),
      savedByDelta: Math.min(current.bytesTotal, current.savedByDelta + matchedBytes),
    });
  }

  finish(index: number, resultState: number, errorCode: string): void {
    const current = this.files.get(index);
    if (!current) return;
    this.files.set(index, {
      ...current,
      bytesDone: resultState === 1 ? current.bytesTotal : current.bytesDone,
      state: resultState === 1 ? "done" : errorCode ? "warning" : "failed",
    });
  }

  snapshot(): ReadonlyArray<TransferActiveFile> {
    return [...this.files.values()];
  }
}
