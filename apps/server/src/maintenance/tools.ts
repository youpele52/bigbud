import { realpath } from "node:fs/promises";
import { join } from "node:path";
import type { ProviderKind } from "@bigbud/contracts";
import { resolveCommandPath } from "../utils/commandPath.ts";
import type { InstallationProof } from "./worker.ts";

interface Tool {
  /** The native worker's name for this tool. */
  readonly tool: string;
  /** Providers whose turns run on this tool, and so wait while it is replaced. */
  readonly providers: ReadonlyArray<ProviderKind>;
  /** Background service bigbud restarts after an update. */
  readonly service?: string;
}

export const updatableTools: ReadonlyMap<string, Tool> = new Map<string, Tool>([
  ["gh", { tool: "git_hub_cli", providers: [] }],
  ["pdftotext", { tool: "poppler", providers: [] }],
  ["tesseract", { tool: "tesseract", providers: [] }],
  ["codex", { tool: "codex", providers: ["codex"] }],
  // CLIProxyAPI chats run the Claude CLI, so they wait for it too.
  ["claudeAgent", { tool: "claude_code", providers: ["claudeAgent", "cliProxy"] }],
  ["cliProxy", { tool: "cli_proxy_api", providers: ["cliProxy"], service: "CLIProxyAPI" }],
  ["opencodeV2", { tool: "open_code", providers: ["opencodeV2"], service: "OpenCode" }],
  ["copilot", { tool: "copilot", providers: ["copilot"] }],
  ["cursor", { tool: "cursor", providers: ["cursor"] }],
  ["devin", { tool: "devin", providers: ["devin"] }],
  ["muse", { tool: "muse_code", providers: ["muse"] }],
  ["antigravity", { tool: "antigravity", providers: ["antigravity"] }],
  ["ohMyPi", { tool: "oh_my_pi", providers: ["ohMyPi"] }],
  ["pi", { tool: "pi", providers: ["pi"] }],
]);

const homebrewPrefixes = ["/opt/homebrew", "/usr/local", "/home/linuxbrew/.linuxbrew"];

/** Locates the manager a launcher's own path points at. The worker still has to prove it. */
export async function managerPath(launcher: string): Promise<string | null> {
  const canonical = await realpath(launcher);
  const path = canonical.replaceAll("\\", "/");
  const prefix = homebrewPrefixes.find(
    (root) => path.startsWith(`${root}/Cellar/`) || path.startsWith(`${root}/Caskroom/`),
  );
  if (prefix) return realpath(join(prefix, "bin/brew")).catch(() => null);
  if (path.endsWith(".exe") && path.includes("/shims/"))
    return join(canonical, "../../apps/scoop/current/bin/scoop.ps1");
  if (path.includes("/global/5/node_modules/")) return resolveCommandPath("pnpm");
  if (path.includes("/install/global/node_modules/")) return resolveCommandPath("bun");
  if (path.includes("/yarn/global/node_modules/")) return resolveCommandPath("yarn");
  return path.includes("/node_modules/") ? resolveCommandPath("npm") : null;
}

/** Poppler ships two commands; bigbud uses both, so they must come from one installation. */
export async function popplerIsComplete(launcher: string): Promise<boolean> {
  const renderer = resolveCommandPath("pdftoppm");
  if (!renderer) return false;
  return (await realpath(renderer)) === join(await realpath(launcher), "..", "pdftoppm");
}

export const usesHomebrew = (proof: InstallationProof) => proof.installer.startsWith("homebrew_");

const reasons: Record<string, string> = {
  not_yet_proven:
    "bigbud can check this tool, but updating it this way has not been tested yet. Use its original installer.",
  unknown_installer: "bigbud could not tell which installer put this tool here.",
  manual_installer: "This copy is managed by another installer. Update it there.",
  installer_unavailable: "bigbud could not find the installer that manages this copy.",
  windows_manual: "On Windows, update this tool with its original installer.",
  unsupported_platform: "Updating this tool from bigbud is not supported on this system.",
  admin_required: "Updating this copy needs admin rights. Use its original installer.",
  sign_in_required: "Sign in to this tool first, then check again.",
  custom_channel: "This copy follows a custom release channel. Update it yourself.",
  custom_location: "This copy is in a custom location. Update it yourself.",
  custom_source: "This copy came from a custom package source. Update it yourself.",
  pinned: "The original installer has pinned this version.",
  updates_disabled: "Updates are turned off in this tool's own settings.",
  settings_unreadable: "bigbud could not read this tool's own update settings.",
  no_version_source: "This tool does not publish a version bigbud can check.",
  source_unverified: "bigbud could not confirm where this copy came from.",
  evidence_unreadable: "bigbud could not read this tool's files to confirm its installer.",
  uninstall_artifacts: "This package removes extra files when it updates. Update it yourself.",
  identity_changed: "This tool changed while bigbud was checking it. Check again.",
  incompatible_version: "The newest version does not support this system.",
  version_unhealthy: "The installed copy does not start.",
  release_missing: "No release information was found for this tool.",
  release_malformed: "The release information for this tool could not be read.",
  release_unverified: "bigbud could not verify the newest release of this tool.",
  pnpm_removes_failed:
    "pnpm 10 and older can remove a tool when its update fails. Install this tool again with a newer pnpm.",
  shared_install:
    "This copy was installed together with other packages. Update them with your package manager.",
  manager_version:
    "Another version of the package manager installed this copy. Update it yourself, or type your own command.",
  missing: "bigbud could not find this program.",
  command_invalid: "This command can’t be run. Edit it and save it again.",
  release_disabled: "The package source has withdrawn this tool.",
};
/** Plain words for a worker reason code; unknown codes stay generic instead of leaking. */
export const reasonText = (code: string | null) =>
  (code && reasons[code]) || "Update this tool with its original installer.";

const parts = (value: string) => (value.match(/\d+/g) ?? []).map(Number);
/** Compares release numbers part by part, so `1.57.0_1` is newer than `1.57.0`. */
export function versionAtLeast(installed: string, target: string): boolean {
  const [left, right] = [parts(installed), parts(target)];
  if (left.length === 0 || right.length === 0) return installed === target;
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const difference = (left[i] ?? 0) - (right[i] ?? 0);
    if (difference !== 0) return difference > 0;
  }
  return true;
}
