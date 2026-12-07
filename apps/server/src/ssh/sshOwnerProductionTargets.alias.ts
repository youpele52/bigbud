import type { SshConfigAliasHint } from "./sshConfigProfileAliases.ts";
import type { SshExecutionTarget } from "./sshExecutionTarget.ts";

/**
 * How a structured target id (`ssh:host=<h>&...`) whose host is a declared ssh_config `Host`
 * alias is resolved, as plain `ssh <alias>` would. The workspace dialog saves an SSH-config host
 * in this structured form (it carries the auth mode and transport), so the alias must apply in
 * every auth mode and on both transports, not only for passwords.
 *
 * - No explicit user or port, or ones equal to the alias's own: the alias descriptor, so the
 *   owner applies the alias policy, its trust and its ProxyJump route.
 * - An explicit key, or a user or port that differs (they win over the config, as
 *   `ssh -i/-l/-p` do): a structured descriptor dialling the alias's `HostName`, for a direct
 *   alias only. The owner re-resolves an alias descriptor exactly, so it cannot honour another
 *   value through a jump host or proxy command; that one case is a typed `alias-override`
 *   refusal. An explicit key always counts, so `descriptorServesTarget` can decide from the id.
 * - A password sign-in on a direct alias: also a structured descriptor (its own owner target).
 *   The owner keeps one descriptor per target id for its whole epoch, and the alias's key or
 *   agent form (`ssh:<alias>`, the SSH-config picker's `auth=ssh-key`) has the same id, so the
 *   two forms would refuse each other with `targetMismatch` until bigbud restarts. A
 *   jump-routed alias keeps the alias descriptor: only it can carry the route (its password
 *   and key forms share the alias id; the owner rebuilds that target while it is idle).
 *   The override names no key (a password master never offers one) and dials the alias's
 *   `HostName`, `User`, `Port`, `HostKeyAlias` and `UserKnownHostsFile` only. As a structured
 *   target the owner applies no other alias setting: `ForwardAgent`, `ServerAliveInterval` /
 *   `ServerAliveCountMax`, `SendEnv`, a second or global known_hosts file
 *   (`GlobalKnownHostsFile`, more than one `UserKnownHostsFile`) and `@cert-authority` trust
 *   are dropped for this sign-in.
 *
 * @module sshOwnerProductionTargets.alias
 */

export type StructuredAliasResolution = "alias" | "override" | "override-refused";

/** Whether a structured id asks for a key, user or port other than the alias's own. */
export function overridesAlias(
  target: Pick<SshExecutionTarget, "user" | "port" | "keyPath">,
  alias: { readonly user?: string | undefined; readonly port: string | number },
): boolean {
  return (
    target.keyPath !== undefined ||
    (target.user !== undefined && target.user !== alias.user) ||
    (target.port !== undefined && Number(target.port) !== Number(alias.port))
  );
}

/** The resolution for a structured target whose host is a declared alias. */
export function resolveStructuredAlias(
  target: SshExecutionTarget,
  hint: SshConfigAliasHint,
): StructuredAliasResolution {
  const direct = hint.route === "direct";
  if (overridesAlias(target, hint)) return direct ? "override" : "override-refused";
  return direct && target.authMode === "password" ? "override" : "alias";
}
