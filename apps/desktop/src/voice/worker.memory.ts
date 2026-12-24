import { freemem, totalmem } from "node:os";

export function hasVoiceMemory(bytes = 0) {
  const memory = process.platform === "darwin" ? process.getSystemMemoryInfo?.() : undefined;
  // Free pages alone exclude the reclaimable file cache on macOS.
  const available =
    memory && Number.isFinite(memory.free + memory.fileBacked)
      ? (memory.free + memory.fileBacked) * 1024
      : freemem();
  const reserve = Math.max(512 * 1024 ** 2, totalmem() * 0.05);
  return available >= bytes + reserve;
}
