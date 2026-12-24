import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import type { ServerProvider, ServerSettings } from "@bigbud/contracts";
import type { DesktopFacts } from "@bigbud/contracts/server/maintenance.transport.ts";
import type { MaintenanceProgram } from "@bigbud/contracts/server/maintenance.ts";
import { copilotRuntimeRoot } from "@bigbud/shared/copilotRuntime.paths";
import { discoverCopilotRuntime } from "../provider/Layers/Copilot/Runtime.discovery.ts";
import { COPILOT_RUNTIME_VERSION } from "../provider/Layers/Copilot/Runtime.release.ts";
import { resolvePiInvocation } from "../provider/Layers/Pi/Cli.ts";
import { resolveCommandPath } from "../utils/commandPath.ts";
import { parseSshExecutionTarget } from "../ssh/sshExecutionTarget.ts";
import type { RemoteAgentUpdateTargetIdentity } from "../remote-agent/remoteAgentUpdate.coordinator.ts";
import { checksEnabled, type PolicySnapshot } from "./policy.ts";
import { compareCodexCliVersions } from "../provider/codexCliVersion.ts";

export const fingerprint = (...fields: unknown[]) =>
  createHash("sha256").update(JSON.stringify(fields)).digest("hex");
export const remoteId = (target: RemoteAgentUpdateTargetIdentity) =>
  `remote:${fingerprint(target.executionTargetId, target.root)}`;
export type Installation = {
  external?: import("./external.ts").ExternalPlan;
  program: MaintenanceProgram;
  evidence: string;
  target?: RemoteAgentUpdateTargetIdentity;
};
export function program(
  id: string,
  name: string,
  details: Partial<MaintenanceProgram> = {},
): MaintenanceProgram {
  return {
    id,
    name,
    host: "This computer",
    category: "program",
    installer: "Unknown",
    path: null,
    installed: null,
    running: null,
    available: null,
    enabled: false,
    canToggle: false,
    canUpdate: false,
    canCancel: false,
    status: "Check only",
    reason: null,
    releaseNotes: null,
    progress: null,
    lastChecked: null,
    nextCheck: null,
    ...details,
  };
}
/** A tool with the user's own command has no source to check, so that switch does not apply. */
export const rowChecksEnabled = (snapshot: PolicySnapshot, { program }: Installation) =>
  !!program.ownCommand || checksEnabled(snapshot, program.id);
export function applyPolicy(row: Installation, snapshot: PolicySnapshot) {
  const value = snapshot.items.get(row.program.id);
  const trusted = value?.evidence === row.evidence;
  const enabled =
    row.program.canToggle &&
    (value ? trusted && value.enabled === 1 : row.program.id === "desktop");
  const skipped = trusted && !!row.program.available && value.skipped === row.program.available;
  const { ownCommand } = row.program;
  return {
    ...row.program,
    // Saved consent, also while the tool cannot be read and so cannot be updated.
    ...(ownCommand && {
      ownCommand: { ...ownCommand, automatic: trusted && value.enabled === 1 },
    }),
    checksEnabled: rowChecksEnabled(snapshot, row),
    enabled,
    lastChecked: trusted ? value.checked : row.program.lastChecked,
    status: skipped ? "Release skipped" : row.program.status,
    reason:
      value?.enabled && !trusted
        ? "Installation changed. Enable updates again to confirm."
        : row.program.reason,
  };
}
export function desktopInstallation(facts: DesktopFacts) {
  const s = facts.state;
  const supported = s.enabled && (s.isCodeSigned || s.platform === "linux");
  return {
    program: program("desktop", "bigbud desktop", {
      category: "managed",
      installer: "bigbud desktop updater",
      installed: s.currentVersion,
      running: s.currentVersion,
      available: s.availableVersion,
      canCheck: s.enabled,
      canToggle: supported,
      canUpdate: supported && s.status === "available",
      status: s.status === "downloaded" ? "Ready on safe quit" : s.status,
      progress:
        s.downloadPercent === null ? null : Math.min(1, Math.max(0, s.downloadPercent / 100)),
      reason: supported ? null : "Requires a supported packaged installation.",
      lastChecked: s.checkedAt ? Date.parse(s.checkedAt) : null,
      releaseNotes: "https://github.com/youpele52/bigbud/releases",
    }),
    evidence: fingerprint("desktop", s.platform, s.appArch, s.isCodeSigned),
  };
}
export function remoteInstallation(target: RemoteAgentUpdateTargetIdentity): Installation {
  const id = remoteId(target);
  return {
    target,
    evidence: id,
    program: program(id, "bigbud remote agent", {
      category: "managed",
      host: parseSshExecutionTarget(target.executionTargetId)?.host ?? "Remote host",
      installer: "Verified bigbud release",
      canCheck: true,
      canToggle: true,
      status: "Check on connection",
      reason: "A prepared build activates only on a safe reconnect.",
    }),
  };
}
export async function managedCopilot(settings: ServerSettings): Promise<Installation> {
  const selected = await discoverCopilotRuntime(
    settings.providers.copilot.binaryPath,
    copilotRuntimeRoot(),
    { probe: false },
  );
  const managed = selected.source === "managed" && selected.available;
  const bundled = selected.source === "bundled-native" || selected.source === "sdk";
  const canUpdate =
    managed &&
    !!selected.version &&
    /^\d+\.\d+\.\d+$/.test(selected.version) &&
    compareCodexCliVersions(selected.version, COPILOT_RUNTIME_VERSION) < 0;
  return {
    program: program("copilot", "GitHub Copilot", {
      installer: managed ? "bigbud managed" : bundled ? "Bundled with bigbud" : "External",
      category: !selected.available ? "missing" : managed || bundled ? "managed" : "program",
      path: selected.path ?? null,
      installed: selected.version,
      ...(managed ? { canCheck: true } : {}),
      canToggle: managed,
      canUpdate,
      available: canUpdate ? COPILOT_RUNTIME_VERSION : null,
      status: canUpdate
        ? "Update available"
        : managed
          ? "Current"
          : bundled
            ? "App-managed"
            : "Check only",
      reason: managed ? null : bundled ? "Updated with bigbud." : null,
    }),
    evidence: fingerprint(
      selected.source,
      managed ? copilotRuntimeRoot() : selected.path,
      settings.providers.copilot.binaryPath,
    ),
  };
}

const helpers = [
  ["gh", "GitHub CLI"],
  ["pdftotext", "Poppler"],
  ["tesseract", "Tesseract"],
  ["git", "Git"],
  ["ssh", "OpenSSH"],
  ["tailscale", "Tailscale"],
  ["ollama", "Ollama"],
];
const linux = [
  ["bwrap", "bubblewrap"],
  ["espeak-ng", "eSpeak NG"],
  ["plocate", "File index"],
  ["wl-copy", "Clipboard"],
  ["gio", "Trash"],
  ["xdg-open", "Desktop integration"],
];
export async function inventory(settings: ServerSettings, providers: readonly ServerProvider[]) {
  const p = settings.providers;
  const pi = resolvePiInvocation(p.pi.binaryPath);
  const definitions: readonly (readonly [string, string, string])[] = [
    ["codex", "Codex", p.codex.binaryPath],
    ["claudeAgent", "Claude Code", p.claudeAgent.binaryPath],
    ["cursor", "Cursor", p.cursor.binaryPath],
    ["devin", "Devin", p.devin.binaryPath],
    ["muse", "Muse Code", p.muse.binaryPath],
    ["antigravity", "Antigravity", p.antigravity.binaryPath],
    ["ohMyPi", "oh-my-pi", p.ohMyPi.binaryPath],
    ["pi", "Pi", pi.bundledCliPath ?? p.pi.binaryPath],
    ["cliProxy", "CLIProxyAPI", resolveCommandPath("cliproxyapi") ?? "cli-proxy-api"],
  ];
  const result: Installation[] = [await managedCopilot(settings)];
  const shared = providers.find((pr) => pr.provider === "opencodeV2");
  const opencode = resolveCommandPath(p.opencodeV2.binaryPath || "opencode");
  result.push({
    evidence: fingerprint("opencodeV2", opencode),
    program: program("opencodeV2", "OpenCode", {
      path: opencode,
      category: opencode ? "program" : "missing",
      installer: "Unknown",
      running: shared?.version ?? null,
      status: opencode ? "Check only" : "Not installed",
      reason: opencode ? null : "Set up this provider to use it.",
    }),
  });
  for (const [id, name, command] of definitions) {
    const provider = providers.find((pr) => pr.provider === id);
    const bundled = id === "pi" && !!pi.bundledCliPath;
    const path = bundled ? command : resolveCommandPath(command);
    const version = provider?.cliProxyVersion?.installedVersion ?? provider?.version ?? null;
    const canonical = path ? await realpath(path).catch(() => null) : null;
    result.push({
      evidence: fingerprint(id, path, canonical),
      program: program(id, name, {
        path,
        category: bundled ? "managed" : path ? "program" : "missing",
        installed: version,
        running: provider?.cliProxyVersion?.runtimeVersion ?? null,
        installer: bundled ? "Bundled with bigbud" : "Unknown",
        status: bundled ? "App-managed" : path ? "Check only" : "Not installed",
        reason: bundled ? "Updated with bigbud." : path ? null : "Set up this provider to use it.",
      }),
    });
  }
  for (const [id, name] of [...helpers, ...(process.platform === "linux" ? linux : [])]) {
    if (!id || !name) continue;
    const path =
      resolveCommandPath(id) ??
      (id === "plocate"
        ? resolveCommandPath("locate")
        : id === "wl-copy"
          ? resolveCommandPath("xclip")
          : null);
    result.push({
      evidence: fingerprint(id, path),
      program: program(id, name, {
        path,
        installer: ["tailscale", "ollama"].includes(id) ? "Vendor-managed" : "System or external",
        category: path ? "program" : "missing",
        status: path ? "Detected" : "Optional helper unavailable",
        reason: path
          ? "Use the original installer unless ownership is verified."
          : "Only needed for the associated feature.",
      }),
    });
  }
  return result;
}
