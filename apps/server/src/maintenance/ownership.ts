import { join } from "node:path";
import * as Schema from "effect/Schema";
import { resolveCommandPath } from "../utils/commandPath.ts";
import { fingerprint, type Installation } from "./inventory.ts";

// A path selects a read-only probe, never the installer or an execution grant.
export function inventoryProbe(canonical: string, launcher: string, tool: string) {
  const path = canonical.replaceAll("\\", "/");
  const manager = path.includes("/global/5/node_modules/")
    ? "pnpm"
    : path.includes("/install/global/node_modules/")
      ? "bun"
      : path.includes("/yarn/global/node_modules/")
        ? "yarn"
        : path.endsWith(".exe") && path.includes("/shims/")
          ? "scoop"
          : null;
  if (!manager) return undefined;
  const managerPath =
    manager === "scoop"
      ? join(canonical, "../../apps/scoop/current/bin/scoop.ps1")
      : resolveCommandPath(manager);
  if (!managerPath) return null;
  return { manager, launcher_path: launcher, tool, manager_path: managerPath };
}
const record = Schema.Struct({
  manager: Schema.Literals(["pnpm", "bun", "yarn", "scoop"]),
  version: Schema.String,
  record_digest: Schema.String,
});
export function applyOwnership(row: Installation, data: unknown) {
  if (!Schema.is(record)(data)) return;
  const p = row.program;
  p.installer = { pnpm: "Global pnpm", bun: "Global Bun", yarn: "Global Yarn", scoop: "Scoop" }[
    data.manager
  ];
  p.installed = data.version;
  p.status = "Manual update";
  p.reason = `Use ${p.installer} to update this installation. Unattended changes have not been qualified.`;
  p.canUpdate = false;
  p.canToggle = false;
  p.available = null;
  delete row.external;
  row.evidence = fingerprint(p.id, p.path, data.record_digest);
}
