import { execFile } from "node:child_process";
import { freemem } from "node:os";
import { promisify } from "node:util";

export function macPackageBudget(
  freeBytes: number,
  info: Pick<Electron.SystemMemoryInfo, "fileBacked" | "purgeable" | "total">,
  pressure: string,
) {
  if (pressure === "2" || pressure === "4") return 0;
  if (
    pressure !== "1" ||
    ![info.fileBacked, info.purgeable, info.total].every(
      (value) => Number.isSafeInteger(value) && value >= 0,
    )
  )
    return freeBytes;
  // macOS keeps idle RAM in the file cache. Count only a fraction, never add overlapping pools.
  const reclaimableKiB = Math.min(info.total / 8, Math.max(info.fileBacked / 4, info.purgeable));
  return Math.min(info.total * 1024, freeBytes + Math.floor(reclaimableKiB * 1024));
}

export async function availablePackageMemory(): Promise<number> {
  if (process.platform !== "darwin" || typeof process.getSystemMemoryInfo !== "function")
    return freemem();
  try {
    const { stdout } = await promisify(execFile)(
      "/usr/sbin/sysctl",
      ["-n", "kern.memorystatus_vm_pressure_level"],
      { timeout: 1000, maxBuffer: 256, env: { PATH: "/usr/bin:/bin" } },
    );
    return macPackageBudget(freemem(), process.getSystemMemoryInfo(), stdout.trim());
  } catch {
    return freemem();
  }
}
