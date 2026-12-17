import { lstatSync } from "node:fs";
import { join } from "node:path";

// Removal alone cannot reactivate work admitted before an emergency stop.
export function maintenanceStop(stateDir: string, setting = process.env.BIGBUD_MAINTENANCE_STOP) {
  const marker = join(stateDir, "maintenance.stop");
  let stopped = setting === "1";
  return () => {
    if (!stopped) {
      try {
        stopped = lstatSync(marker, { throwIfNoEntry: false }) !== undefined;
      } catch {
        stopped = true;
      }
    }
    return stopped;
  };
}
