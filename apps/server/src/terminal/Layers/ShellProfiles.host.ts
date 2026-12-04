import { createHash } from "node:crypto";
import { SSH_HOST_PHRASE } from "@bigbud/contracts/constants/sshHost.constant.ts";
import type { ShellHostScope } from "@bigbud/contracts/workspace/terminalShell.ts";
import { parseWslTerminalTargetId } from "@bigbud/shared/terminalExecutionTarget";
import { isLocalExecutionTarget } from "../../executionTargets.ts";
import { isDirectSshExecutionTarget } from "../../remote-agent/remoteAgentTransport.ts";
import type { ShellProfileTarget } from "../Services/ShellProfiles.ts";
import { LOCAL_SHELL_HOST } from "./ShellProfiles.identity.ts";
import { remoteShellHost } from "./ShellProfiles.remote.identity.ts";

/**
 * The single expected-host rule for a terminal's shell inventory and profile checks: local,
 * a direct-SSH owner target (inventory from the Rust owner's `list_terminal_shells`), or an
 * agent/WSL target (`remoteShellHost`). Every check that compares an inventory or a resolved
 * profile with its terminal must use this, so a listing source and its check never disagree.
 *
 * @module ShellProfiles.host
 */

/** Direct-SSH owner inventory host: the configured target, never connection details. */
export function sshOwnerShellHost(executionTargetId: string): ShellHostScope {
  return {
    kind: "ssh",
    hostId: createHash("sha256")
      .update(JSON.stringify(["ssh-owner", executionTargetId]))
      .digest("hex"),
  };
}

/** Throws for a target whose identity cannot be resolved (the caller maps it to a typed error). */
export function terminalShellHost(target: ShellProfileTarget): ShellHostScope {
  if (isLocalExecutionTarget(target.executionTargetId)) {
    if (target.wslIdentity) throw new Error("A local terminal has no WSL identity.");
    return LOCAL_SHELL_HOST;
  }
  if (isDirectSshExecutionTarget(target.executionTargetId) && !target.wslIdentity)
    return sshOwnerShellHost(target.executionTargetId);
  return remoteShellHost(target);
}

/**
 * A neutral, value-free name for a terminal's host in server error text: never a host, user,
 * alias or distribution. The web names an SSH host by replacing `SSH_HOST_PHRASE`.
 */
export function terminalShellHostLabel(executionTargetId: string): string {
  if (isLocalExecutionTarget(executionTargetId)) return "this computer";
  if (parseWslTerminalTargetId(executionTargetId)) return "this WSL distribution";
  return SSH_HOST_PHRASE;
}
