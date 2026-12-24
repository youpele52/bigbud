/**
 * Runs a fixed Windows system tool (`reg.exe`, `whoami.exe`) for identity reads: the executable is
 * the absolute `%SystemRoot%\System32` path, never a PATH lookup, and it is started without a shell
 * under a fixed environment and a timeout. Arguments are constant at every call site.
 *
 * @module windowsSystemTool
 */
import { execFileSync } from "node:child_process";
import path from "node:path";

export type WindowsSystemTool = "reg.exe" | "whoami.exe";

const DEFAULT_SYSTEM_ROOT = "C:\\Windows";

/** `%SystemRoot%` when it is a plain absolute drive path; otherwise the default location. */
export function windowsSystemRoot(value: string | undefined = process.env.SystemRoot): string {
  const trimmed = value?.trim();
  return trimmed && /^[A-Za-z]:\\[^"%<>|?*\r\n]*$/.test(trimmed)
    ? trimmed.replace(/\\+$/, "")
    : DEFAULT_SYSTEM_ROOT;
}

/** stdout of the tool, or undefined off Windows and on any failure (callers fail closed). */
export function runWindowsSystemTool(
  tool: WindowsSystemTool,
  args: readonly string[],
): string | undefined {
  if (process.platform !== "win32") return undefined;
  const systemRoot = windowsSystemRoot();
  const system32 = path.win32.join(systemRoot, "System32");
  try {
    return execFileSync(path.win32.join(system32, tool), [...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5000,
      windowsHide: true,
      shell: false,
      env: { SystemRoot: systemRoot, PATH: system32 },
    });
  } catch {
    return undefined;
  }
}
