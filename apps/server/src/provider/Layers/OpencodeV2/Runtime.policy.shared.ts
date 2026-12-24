import path from "node:path";
import os from "node:os";
import type { PermissionRuleset } from "@opencode/client";
import type { ProviderSession } from "@bigbud/contracts";
import { v2SharedProtectedResources } from "./Runtime.policy.shared.paths.ts";

/** Native host-user trust, not a sandbox; policy changes affect this owned session only.
 * `localWorkspace` must be proven by the caller: native subagents are allowed only in local
 * Full access, where each child follows its own OpenCode permissions (accepted product decision).
 * Children inherit this session's rules when they start, so leaving Full access restores the
 * deny rule only once no child runs (see `Runtime.subagents.policy.ts`). */
export function v2SharedToolPolicy(
  mode: ProviderSession["runtimeMode"],
  database: string | undefined,
  enabled: boolean,
  registrationFile?: string,
  localWorkspace = false,
): PermissionRuleset {
  if (!enabled) return [{ action: "*", resource: "*", effect: "deny" }];
  const home = os.homedir();
  const protectedPaths = [
    ...(database ? [path.dirname(database)] : []),
    path.join(process.env.XDG_DATA_HOME ?? path.join(home, ".local", "share"), "opencode"),
    path.join(process.env.XDG_CONFIG_HOME ?? path.join(home, ".config"), "opencode"),
    path.join(process.env.XDG_STATE_HOME ?? path.join(home, ".local", "state"), "opencode"),
    ...(registrationFile ? [path.dirname(registrationFile)] : []),
  ];
  return [
    { action: "*", resource: "*", effect: mode === "full-access" ? "allow" : "ask" },
    { action: "edit", resource: "*", effect: mode === "approval-required" ? "ask" : "allow" },
    { action: "question", resource: "*", effect: "allow" },
    { action: "external_directory", resource: "*", effect: "ask" },
    // Native children are not canonical bigbud threads; other modes and remote work deny them.
    {
      action: "subagent",
      resource: "*",
      effect: mode === "full-access" && localWorkspace ? "allow" : "deny",
    },
    ...v2SharedProtectedResources(protectedPaths).flatMap((resource) =>
      ["read", "edit", "external_directory"].map((action) => ({
        action,
        resource,
        effect: "deny" as const,
      })),
    ),
  ];
}
