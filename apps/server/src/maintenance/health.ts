import { hasExternalSource, verifyExternal } from "./external.ts";
import type { Owner } from "./owner.ts";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { copilotRuntimeRoot, readManagedCopilotRuntime } from "@bigbud/shared/copilotRuntime.paths";
import { activeCopilotLeases, withCopilotRuntimeLock } from "@bigbud/shared/copilotRuntime.storage";
import { COPILOT_RUNTIME_VERSION } from "../provider/Layers/Copilot/Runtime.release.ts";
import { localCopilotTarget } from "../provider/Layers/Copilot/Runtime.discovery.ts";
import type { Installation } from "./inventory.ts";

export async function activeVersionVerified(owner: Owner, row: Installation, expected: string) {
  const p = row.program;
  if (expected && p.id !== "copilot" && hasExternalSource(p))
    return verifyExternal(owner, row, expected).catch(() => false);
  if (!expected || p.installed !== expected) return false;
  if (p.id !== "copilot") return p.running === expected;
  if (p.installer !== "bigbud managed" || !p.path || expected !== COPILOT_RUNTIME_VERSION)
    return false;
  const root = copilotRuntimeRoot();
  return withCopilotRuntimeLock(root, async () => {
    const current = readManagedCopilotRuntime(root, COPILOT_RUNTIME_VERSION, localCopilotTarget());
    if (
      !current ||
      current.path !== p.path ||
      current.version !== expected ||
      (await activeCopilotLeases(root)) !== 0
    )
      return false;
    const result = await promisify(execFile)(current.path, ["--version"], {
      cwd: current.directory,
      windowsHide: true,
      timeout: 5000,
      maxBuffer: 16384,
      env: {
        ...(process.platform === "win32" ? { SystemRoot: process.env.SystemRoot } : {}),
        NO_COLOR: "1",
      },
    });
    return (
      /^(?:GitHub Copilot(?: CLI)?\s+)?v?(\d+\.\d+\.\d+)(?:\s|$)/i.exec(
        result.stdout.trim(),
      )?.[1] === expected &&
      readManagedCopilotRuntime(root, COPILOT_RUNTIME_VERSION, localCopilotTarget())?.path ===
        current.path
    );
  }).catch(() => false);
}
