import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { uptime } from "node:os";

/**
 * Boot dating for the SSH owner launch gate. PIDs restart after a reboot, so a gate
 * from an earlier boot names a dead backend even when its PID now belongs to an
 * unrelated process. A kernel boot identifier answers that exactly; where none is
 * readable, the gate's wall-clock start is compared with the boot time from uptime.
 *
 * @module sshOwnerProductionClient.gateBoot
 */

/** Uptime is whole seconds; the slack keeps a gate written right after boot live. */
const BOOT_TIME_SLACK_MS = 5_000;

let cachedBootId: string | null | undefined;

function readBootId(): string | null {
  try {
    if (process.platform === "linux") {
      return readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim() || null;
    }
    if (process.platform === "darwin") {
      const value = execFileSync("/usr/sbin/sysctl", ["-n", "kern.bootsessionuuid"], {
        encoding: "utf8",
        timeout: 2_000,
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
      return value || null;
    }
  } catch {
    // Unreadable: fall back to the uptime comparison.
  }
  return null;
}

/** This boot's kernel identifier, read once per process; `undefined` where none exists. */
export function currentSshOwnerBootId(): string | undefined {
  if (cachedBootId === undefined) cachedBootId = readBootId();
  return cachedBootId ?? undefined;
}

/** True only when the gate's own timestamp predates the current boot. */
export const gateWrittenBeforeBoot = (
  startedAt: number | undefined,
  now = Date.now(),
  uptimeSeconds = uptime(),
) => startedAt !== undefined && startedAt < now - uptimeSeconds * 1000 - BOOT_TIME_SLACK_MS;

/**
 * Whether a gate belongs to an earlier boot. Matching or differing boot identifiers
 * decide alone, so wall-clock steps (NTP) never misdate a live gate; without both,
 * the uptime comparison applies.
 */
export function gateFromEarlierBoot(
  gate: { readonly startedAt?: number; readonly bootId?: string },
  bootId = currentSshOwnerBootId(),
  now = Date.now(),
  uptimeSeconds = uptime(),
): boolean {
  if (gate.bootId !== undefined && bootId !== undefined) return gate.bootId !== bootId;
  return gateWrittenBeforeBoot(gate.startedAt, now, uptimeSeconds);
}
