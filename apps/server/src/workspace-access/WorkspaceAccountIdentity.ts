/**
 * Workspace owner account identity: `uid:<n>` on Linux and macOS, `sid:S-1-…` on Windows (the
 * process token's user SID, the form the Rust remote agent's Windows owner reports). Each form is
 * accepted only for its own platform, so a POSIX owner can never present a SID or the reverse.
 *
 * This is identity plumbing only. Whether a Windows owner may attest a destination is decided by
 * `WorkspaceNativeSandbox.windows.ts` (`ownerAttestation`), which still refuses it.
 *
 * @module WorkspaceAccountIdentity
 */
import type { WorkspaceDestinationOwner } from "@bigbud/contracts/orchestration/orchestration.workspaceDestination.ts";
import { runWindowsSystemTool } from "@bigbud/shared/windowsSystemTool";

type Platform = WorkspaceDestinationOwner["platform"];

const UID = /^uid:(?:0|[1-9]\d{0,9})$/;
/** Revision 1, a decimal (or 48-bit hex) authority and 1-15 decimal sub-authorities. */
const SID = /^S-1-(?:\d{1,15}|0x[0-9A-Fa-f]{12})(?:-\d{1,10}){1,15}$/;
/** The Rust owner's bound on the SID text. */
const MAX_SID_LENGTH = 184;

export const isWindowsSid = (value: string) => value.length <= MAX_SID_LENGTH && SID.test(value);

/** Whether `identity` is a well-formed account identity for an owner on `platform`. */
export function isWorkspaceAccountIdentity(platform: Platform, identity: string): boolean {
  return platform === "win32"
    ? identity.startsWith("sid:") && isWindowsSid(identity.slice("sid:".length))
    : UID.test(identity);
}

/** The SID from `whoami /user /fo csv /nh`: exactly one row, `"DOMAIN\user","S-1-…"`. */
export function parseWhoamiUserSid(output: string): string | undefined {
  const rows = output
    .split(/\r?\n/)
    .map((row) => row.trim())
    .filter(Boolean);
  if (rows.length !== 1) return undefined;
  const sid = /^"(?:[^"]|"")*","([^"]*)"$/.exec(rows[0]!)?.[1];
  return sid && isWindowsSid(sid) ? sid : undefined;
}

export interface WorkspaceAccount {
  readonly platform: Platform;
  readonly accountIdentity: string;
}

export interface WorkspaceAccountProbe {
  readonly platform?: NodeJS.Platform;
  readonly geteuid?: () => number | undefined;
  readonly windowsSid?: () => string | undefined;
}

let cachedSid: { readonly sid: string | undefined } | undefined;

/** This process's user SID, read once (a process token's user never changes). */
export function currentWindowsAccountSid(): string | undefined {
  cachedSid ??= {
    sid: parseWhoamiUserSid(
      runWindowsSystemTool("whoami.exe", ["/user", "/fo", "csv", "/nh"]) ?? "",
    ),
  };
  return cachedSid.sid;
}

/** This backend's own owner account, or null where the platform has no supported identity. */
export function currentWorkspaceAccount(
  probe: WorkspaceAccountProbe = {},
): WorkspaceAccount | null {
  const platform = probe.platform ?? process.platform;
  if (platform === "linux" || platform === "darwin") {
    const uid = (probe.geteuid ?? (() => process.geteuid?.()))();
    const accountIdentity = `uid:${uid}`;
    return uid !== undefined && isWorkspaceAccountIdentity(platform, accountIdentity)
      ? { platform, accountIdentity }
      : null;
  }
  if (platform === "win32") {
    const sid = (probe.windowsSid ?? currentWindowsAccountSid)();
    const accountIdentity = `sid:${sid}`;
    return sid !== undefined && isWorkspaceAccountIdentity(platform, accountIdentity)
      ? { platform, accountIdentity }
      : null;
  }
  return null;
}
