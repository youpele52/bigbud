/**
 * Windows platform machine id: `HKLM\SOFTWARE\Microsoft\Cryptography\MachineGuid`.
 *
 * Read with `reg.exe query … /reg:64` so a 32-bit process sees the 64-bit registry view, the same
 * value the native Rust remote agent reads. The GUID is normalised exactly like the agent's Windows
 * owner (`workspace_scoped.metadata.windows.rs`): lower-cased, validated as 8-4-4-4-12 hex and
 * refused when all zero, so `machineIdentityFromPlatformId` yields the identical `machine-v1:`
 * digest in both languages. The raw GUID is never stored or logged.
 *
 * @module machineIdentity.windows
 */
import { runWindowsSystemTool } from "./windowsSystemTool.ts";

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The canonical (lower-case, validated, non-zero) GUID, or undefined. */
export function normalizeWindowsMachineGuid(raw: string): string | undefined {
  const value = raw.toLowerCase();
  return GUID.test(value) && /[1-9a-f]/.test(value) ? value : undefined;
}

/** The MachineGuid value from `reg query … /v MachineGuid` output, normalised. */
export function parseRegMachineGuid(output: string): string | undefined {
  const match = /^[ \t]*MachineGuid[ \t]+REG_SZ[ \t]+(\S+)[ \t]*\r?$/im.exec(output);
  return match?.[1] ? normalizeWindowsMachineGuid(match[1]) : undefined;
}

export function win32PlatformId(): string | undefined {
  const output = runWindowsSystemTool("reg.exe", [
    "query",
    "HKLM\\SOFTWARE\\Microsoft\\Cryptography",
    "/v",
    "MachineGuid",
    "/reg:64",
  ]);
  return output === undefined ? undefined : parseRegMachineGuid(output);
}
