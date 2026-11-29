import { SSH_HOST_PHRASE_PATTERN } from "@bigbud/contracts/constants/sshHost.constant.ts";
import type { ServerSshConfigHost } from "@bigbud/contracts/server/server.sshConfig";

import { parseRemoteExecutionTarget } from "../sidebar/Sidebar.remoteWorkspaces.logic";

/**
 * What an SSH prompt names as its target: the SSH config alias (when the target is one), the
 * login and host it resolves to, a non-default port and the jump hosts on the way. Built from
 * the execution target id plus the backend's own SSH config listing; never shows the id.
 */
export interface SshTargetDescriptor {
  /** The Display name of the host's saved workspaces (`resolveSshHostDisplayName`). */
  readonly displayName: string | null;
  readonly alias: string | null;
  readonly user: string | null;
  readonly host: string;
  readonly port: string | null;
  /** Named jump hosts (`admin@edge`), when known. */
  readonly jumps: readonly string[];
  /** Jump hosts on the route when only their number is known. */
  readonly jumpCount: number;
}

const DEFAULT_SSH_PORT = "22";

/** `via 2 hops` (the config listing's route hint) to 2; anything else is a direct route. */
function routeHops(route: string | undefined): number {
  const match = /^via (\d+) hops?$/u.exec(route?.trim() ?? "");
  return match ? Number(match[1]) : 0;
}

/** Describes an SSH execution target; `configHosts` resolves an alias to its login and host. */
export function describeSshTarget(
  executionTargetId: string | null | undefined,
  configHosts?: readonly ServerSshConfigHost[] | null,
  displayName: string | null = null,
): SshTargetDescriptor | null {
  const parsed = parseRemoteExecutionTarget(executionTargetId);
  if (!parsed) return null;
  const entry = configHosts?.find((host) => host.alias === parsed.host);
  if (!entry)
    return {
      displayName,
      alias: null,
      user: parsed.username,
      host: parsed.host,
      port: parsed.port,
      jumps: [],
      jumpCount: 0,
    };
  return {
    displayName,
    alias: entry.alias,
    user: parsed.username ?? entry.user ?? null,
    host: entry.hostName ?? entry.alias,
    port: parsed.port ?? entry.port ?? null,
    jumps: [],
    jumpCount: routeHops(entry.route),
  };
}

/** `user@host`, with `:port` only when it is not 22 (IPv6 hosts are bracketed then). */
export function formatSshDestination(
  target: Pick<SshTargetDescriptor, "user" | "host" | "port">,
): string {
  const port = target.port?.trim();
  const showPort = Boolean(port) && port !== DEFAULT_SSH_PORT;
  const host = showPort && target.host.includes(":") ? `[${target.host}]` : target.host;
  const authority = target.user ? `${target.user}@${host}` : host;
  return showPort ? `${authority}:${port}` : authority;
}

/** The name a title uses: the Display name, else the alias, else `user@host`. */
export function formatSshTargetName(target: SshTargetDescriptor): string {
  return target.displayName ?? target.alias ?? formatSshDestination(target);
}

/**
 * How messages name a workspace's host: `clawded (46.225.127.53)` — the Display name (else the
 * SSH config alias) with the hostname or IP, no login. Just the host when there is no other
 * name or the name is the host itself.
 */
export function formatSshTargetPhrase(
  target: Pick<SshTargetDescriptor, "displayName" | "alias" | "host">,
): string {
  const name = (target.displayName ?? target.alias)?.trim();
  return name && name !== target.host ? `${name} (${target.host})` : target.host;
}

/** `dev 1 (root@203.0.113.7)`, or just `user@host` when the host has no other name. */
export function formatSshTargetLabel(target: SshTargetDescriptor): string {
  const name = formatSshTargetName(target);
  const destination = formatSshDestination(target);
  return name === destination ? destination : `${name} (${destination})`;
}

/** `via admin@edge`, `via 2 jump hosts`, or null for a direct route. */
export function formatSshJumpRoute(
  target: Pick<SshTargetDescriptor, "jumps" | "jumpCount">,
): string | null {
  if (target.jumps.length > 0) return `via ${target.jumps.join(", ")}`;
  if (target.jumpCount <= 0) return null;
  return `via ${target.jumpCount} jump ${target.jumpCount === 1 ? "host" : "hosts"}`;
}

/** `Jump host 1 of 2 · admin@edge` for one leg of a jump route. */
export function formatSshJumpLeg(leg: number, jumpHosts: number, host: string): string {
  return `Jump host ${leg} of ${jumpHosts} · ${host}`;
}

/** A known_hosts name (`[edge]:2222`, `[edge]:22`, `edge`) as a host and non-default port. */
export function parseKnownHostName(name: string): { host: string; port: string | null } {
  const match = /^\[(.+)\]:(\d+)$/u.exec(name.trim());
  if (!match) return { host: name.trim(), port: null };
  return { host: match[1]!, port: match[2] === DEFAULT_SSH_PORT ? null : match[2]! };
}

/** `/Users/me/.ssh/id` to `~/.ssh/id` (also `/home/me`, `/root` and `C:\Users\me`). */
export function abbreviateHomePath(path: string): string {
  const match =
    /^(?:\/Users\/[^/]+|\/home\/[^/]+|\/root|[A-Za-z]:\\Users\\[^\\]+)(?=[/\\]|$)/u.exec(path);
  return match ? `~${path.slice(match[0].length)}` : path;
}

/** Internal execution target ids (`ssh:dev-1`, `ssh:host=…&auth=…`) inside a message. */
const SSH_TARGET_ID_PATTERN = /(?<![\w-])ssh:[^\s"'`<>()]+/gu;

/**
 * Replaces every internal SSH target id in `text` with the name `describe` gives it (trailing
 * sentence punctuation is kept outside the id). Unparsable ids read "this server".
 */
export function replaceSshTargetIds(
  text: string,
  describe: (executionTargetId: string) => string | null,
): string {
  return text.replace(SSH_TARGET_ID_PATTERN, (match) => {
    const id = match.replace(/[.,;:!?]+$/u, "");
    return `${describe(id) ?? "this server"}${match.slice(id.length)}`;
  });
}

/**
 * Server error text never names an SSH host (it reaches traces); it says `SSH_HOST_PHRASE`.
 * This puts the host's name back where the phrase stands, when the name is known.
 */
export function nameSshHostPhrase(text: string, name: string | null | undefined): string {
  return name ? text.replace(SSH_HOST_PHRASE_PATTERN, name) : text;
}
