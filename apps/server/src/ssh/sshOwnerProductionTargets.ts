import { access, readFile, realpath } from "node:fs/promises";
import OS from "node:os";
import path from "node:path";

import { resolveProfileHostAuth, type SshConfigHostAuth } from "./sshConfigProfileAliases.ts";
import type { SshConfigAliasHint } from "./sshConfigProfileAliases.ts";
import { parseSshExecutionTarget } from "./sshExecutionTarget.ts";
import { isDescriptorHost, validateTargetDescriptor } from "./sshOwnerPickerProof.codec.target.ts";
import type { SshOwnerTargetDescriptor } from "./sshOwnerProductionClient.launch.ts";
import { firstDefaultIdentity } from "./sshOwnerProductionTargets.identities.ts";

/**
 * Production per-target descriptor resolution (W3.7).
 *
 * Maps a runtime `ssh:` target id to the exact descriptor the owner admits.
 * Identity and known-hosts files come from the user's own SSH config for that
 * host (`~/.ssh/config`, read through the bounded, no-spawn alias resolver), or
 * from the target's explicit `keyPath`. A DNS host name is passed through
 * unchanged: the owner resolves it, never this process. An alias whose key lives
 * only in an agent is an agent-mode descriptor (U33). Anything that cannot be
 * determined is a typed refusal rather than a guess. A password target names an identity only when one is configured;
 * its master authenticates only with the password entered in the app. A password target whose
 * host is a declared config alias is an alias descriptor (as plain `ssh` applies the alias, its
 * ProxyJump route included); it names no identity.
 *
 * @module sshOwnerProductionTargets
 */

export type SshOwnerTargetRefusalReason =
  | "not-ssh-target"
  | "password-auth"
  | "no-identity"
  | "no-known-hosts"
  | "no-user"
  | "host-invalid"
  | "config-unreadable"
  | "config-refused"
  | "descriptor-invalid";

export class SshOwnerTargetRefusal extends Error {
  constructor(readonly reason: SshOwnerTargetRefusalReason) {
    super(`The SSH owner cannot resolve this target (${reason}); it stays refused.`);
    this.name = "SshOwnerTargetRefusal";
  }
}

export interface ResolveProductionTargetOptions {
  /** Test-only home directory; production uses the OS account home. */
  readonly home?: string;
}

const expandHome = (value: string, home: string) =>
  value === "~" ? home : value.startsWith("~/") ? path.join(home, value.slice(2)) : value;

async function exists(file: string): Promise<boolean> {
  return access(file).then(
    () => true,
    () => false,
  );
}

interface HostConfig {
  readonly hint: SshConfigAliasHint | undefined;
  readonly auth: SshConfigHostAuth;
  /** Whether a `Host` line declares `host` (an alias, not only `Host *` defaults). */
  readonly declared?: boolean;
  /** `~/.ssh` and its canonical path, when a config was read. */
  readonly scope?: { readonly root: string; readonly canonical: string };
}

/**
 * The owner opens an alias's config directory by its canonical path and
 * rebases every in-scope `IdentityFile` and `UserKnownHostsFile` onto it, then
 * requires the descriptor to match exactly. A symlinked `~/.ssh` (or home, or
 * macOS `/tmp`) must therefore be sent in the same canonical form.
 */
function ownerScopedPath(file: string, scope: HostConfig["scope"]): string {
  if (!scope) return file;
  for (const base of [scope.root, scope.canonical]) {
    const relative = path.relative(base, file);
    if (relative !== "" && !path.isAbsolute(relative) && relative.split(path.sep)[0] !== "..")
      return path.join(scope.canonical, relative);
  }
  return file;
}

/**
 * The user's SSH config facts for `host`. An alias must be declared by a `Host`
 * line; a structured host is still evaluated so `Host *` defaults apply. No
 * config file at all yields no facts.
 */
async function readHostConfig(home: string, host: string, alias: boolean): Promise<HostConfig> {
  const root = path.join(home, ".ssh");
  const sourcePath = path.join(root, "config");
  let content: string;
  try {
    content = await readFile(sourcePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException | undefined)?.code === "ENOENT")
      return { hint: undefined, auth: {} };
    throw new SshOwnerTargetRefusal("config-unreadable");
  }
  const canonical = await realpath(root).catch(() => {
    throw new SshOwnerTargetRefusal("config-unreadable");
  });
  const resolved = await resolveProfileHostAuth({
    root: canonical,
    sourcePath,
    content,
    host,
    // U17: production mode, so `~/` Includes resolve against this home.
    home,
  }).catch(() => {
    throw new SshOwnerTargetRefusal("config-unreadable");
  });
  // A refused source (for example an unevaluated `Match`) fails closed.
  if (resolved.refusals.length > 0) throw new SshOwnerTargetRefusal("config-refused");
  if (alias && !resolved.declared) return { hint: undefined, auth: {} };
  return {
    hint: resolved.hint,
    auth: resolved.auth,
    declared: resolved.declared,
    scope: { root, canonical },
  };
}

/** U33: an agent can hold the key: a configured `IdentityAgent` other than `none`, or none
 * configured while the launcher has an agent (`SSH_AUTH_SOCK`), as plain `ssh` uses it. */
function agentAvailable(identityAgent: string | undefined): boolean {
  if (identityAgent !== undefined) return identityAgent.toLowerCase() !== "none";
  return !!process.env.SSH_AUTH_SOCK;
}

/** Whether `descriptor` is the one this resolver produces for `targetId`. */
export function descriptorServesTarget(
  descriptor: SshOwnerTargetDescriptor,
  targetId: string,
): boolean {
  if (descriptor.kind !== "alias") return descriptor.targetId === targetId;
  if (`ssh:${descriptor.targetId}` === targetId) return true;
  // A password alias is named by a structured id whose host is the alias.
  const target = parseSshExecutionTarget(targetId);
  return (
    descriptor.authMode === "password" &&
    target?.authMode === "password" &&
    target.executionTargetId.includes("=") &&
    target.host === descriptor.targetId
  );
}

/**
 * Resolves the owner descriptor for one runtime target id. Throws
 * `SshOwnerTargetRefusal` with a typed reason; never returns a partial value.
 */
export async function resolveProductionTargetDescriptor(
  targetId: string,
  options: ResolveProductionTargetOptions = {},
): Promise<SshOwnerTargetDescriptor> {
  const target = parseSshExecutionTarget(targetId);
  if (!target) throw new SshOwnerTargetRefusal("not-ssh-target");
  // Password targets are entered in the app (v1.credential.proto); a structured target only,
  // and Windows owners refuse them typed before any prompt (U3).
  const password = target.authMode === "password";
  const home = options.home ?? OS.homedir();
  // A bare `ssh:<alias>` names a config alias; parameters name a structured target.
  const parameterised = target.executionTargetId.includes("=");
  if (password && !parameterised) throw new SshOwnerTargetRefusal("password-auth");
  const { hint, auth, scope, declared } = await readHostConfig(home, target.host, !parameterised);
  // A password target naming a declared alias uses that alias, as plain `ssh` does. Explicit
  // user, port or key fields must not contradict it (the owner re-resolves the alias exactly).
  const passwordAlias = password && declared === true && hint !== undefined;
  if (
    passwordAlias &&
    (target.keyPath !== undefined ||
      (target.user !== undefined && target.user !== hint.user) ||
      (target.port !== undefined && target.port !== hint.port))
  )
    throw new SshOwnerTargetRefusal("config-refused");
  const kind = !parameterised || passwordAlias ? "alias" : "structured";
  if (kind === "alias" && !hint) throw new SshOwnerTargetRefusal("config-refused");
  // U17: no IdentityFile means OpenSSH's default keys, as the owner resolves them.
  const configuredIdentity = target.keyPath ?? auth.identityFile;
  const identity = configuredIdentity ?? (await firstDefaultIdentity(home));
  // U33: an alias whose key lives only in an agent (an `IdentityAgent` such as 1Password, or
  // the launcher's `SSH_AUTH_SOCK`) names its `.pub`, or no key file at all.
  const agentOnly =
    kind === "alias" &&
    !password &&
    (identity?.endsWith(".pub") === true || (!identity && agentAvailable(auth.identityAgent)));
  // A password target needs no key: the owner's password master never offers one.
  if (!identity && !password && !agentOnly) throw new SshOwnerTargetRefusal("no-identity");
  const configuredTrust = auth.userKnownHostsFile;
  const knownHostsFile = expandHome(configuredTrust ?? "~/.ssh/known_hosts", home);
  // Without a configured file, OpenSSH's documented default must exist.
  if (configuredTrust === undefined && !(await exists(knownHostsFile)))
    throw new SshOwnerTargetRefusal("no-known-hosts");
  const host = kind === "alias" ? (hint?.hostName ?? target.host) : target.host;
  if (!isDescriptorHost(host)) throw new SshOwnerTargetRefusal("host-invalid");
  const user = target.user ?? hint?.user;
  if (!user) throw new SshOwnerTargetRefusal("no-user");
  const ownerPath = (file: string) => (kind === "alias" ? ownerScopedPath(file, scope) : file);
  const descriptor: SshOwnerTargetDescriptor = {
    // The owner re-resolves an alias descriptor's policy by its target id, so
    // an alias descriptor carries the bare alias; a structured one keeps the id.
    targetId: kind === "alias" ? target.host : targetId,
    kind,
    host,
    port: Number(target.port ?? hint?.port ?? "22"),
    user,
    authMode: password ? "password" : agentOnly ? "agent" : "key",
    identityFile: identity && !passwordAlias ? ownerPath(expandHome(identity, home)) : "",
    knownHostsFile: ownerPath(knownHostsFile),
    ...(hint?.hostKeyAlias ? { hostKeyAlias: hint.hostKeyAlias } : {}),
  };
  try {
    validateTargetDescriptor(descriptor);
  } catch {
    throw new SshOwnerTargetRefusal("descriptor-invalid");
  }
  return descriptor;
}
