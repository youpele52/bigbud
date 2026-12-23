import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import * as Effect from "effect/Effect";
import { resolveCommandPath } from "../utils/commandPath.ts";
import type { sourceChecks } from "./checks.ts";
import { fingerprint, type Installation } from "./inventory.ts";
import type { Owner } from "./owner.ts";
import { commandFingerprint, ownCommandStore } from "./ownCommand.store.ts";
import { COPILOT_RUNTIME_VERSION } from "../provider/Layers/Copilot/Runtime.release.ts";
import { checksEnabled, intervalPending } from "./policy.ts";
import { releaseMetadata, ReleaseSourceUnavailable } from "./releaseMetadata.ts";
import { managerPath, popplerIsComplete, reasonText, updatableTools } from "./tools.ts";
import {
  identify,
  offer,
  WorkerRefusal,
  type Candidate,
  type Identified,
  type InstallationProof,
  type Offered,
} from "./worker.ts";

/** Everything an update needs, captured when the offer was made. */
export interface ExternalPlan {
  readonly proof: InstallationProof;
  readonly candidate: Candidate;
  readonly command: ReadonlyArray<string>;
  readonly installerLabel: string;
  readonly autoInstall: boolean;
}

/** Stays the same across updates, so consent survives them but not a change of installer. */
export const installationFingerprint = (id: string, path: string, proof: InstallationProof) =>
  proof.user_command
    ? commandFingerprint(id, proof.user_command)
    : fingerprint(
        id,
        path,
        proof.manager_identity,
        proof.package_id,
        proof.source,
        proof.ownership_proof,
      );

/**
 * Earlier versions identified Homebrew by the contents of its script. Consent given for the same
 * launcher, package and Homebrew then is still valid.
 */
async function carryConsent(
  owner: Owner,
  { program: { id, path }, evidence }: Installation,
  proof: InstallationProof,
  previous: string | undefined,
) {
  if (!path || !proof.manager_path || proof.installer !== "homebrew_formula") return false;
  if (!previous || previous === evidence) return false;
  const script = await readFile(proof.manager_path).catch(() => null);
  if (!script) return false;
  const identity = createHash("sha256").update(script).digest("hex");
  const earlier = installationFingerprint(id, path, { ...proof, manager_identity: identity });
  if (earlier !== previous) return false;
  await Effect.runPromise(owner.policy.renameEvidence(id, previous, evidence));
  return true;
}

export async function identifyTool(owner: Owner, id: string, path: string): Promise<Identified> {
  const tool = updatableTools.get(id);
  const own = await Effect.runPromise(ownCommandStore(owner.sql).load(id));
  if (own)
    return identify(owner.request, {
      installation_id: id,
      tool: tool?.tool ?? "custom",
      launcher_path: path,
      manager_path: null,
      user_command: own.command,
    });
  if (!tool) throw new WorkerRefusal("unsupported_tool");
  if (id === "pdftotext" && !(await popplerIsComplete(path)))
    throw new WorkerRefusal("unknown_installer");
  return identify(owner.request, {
    installation_id: id,
    tool: tool.tool,
    launcher_path: path,
    manager_path: await managerPath(path),
  });
}

export const isFileError = (error: unknown) =>
  error instanceof Error && "syscall" in error && "code" in error;

/** Asks the release source, then the worker, what this exact installer would install. */
export async function currentOffer(owner: Owner, identified: Identified): Promise<Offered | null> {
  if (!identified.proof) return null;
  const metadata = identified.release_url ? await releaseMetadata(identified.release_url) : null;
  if (identified.release_url && metadata === null) return null;
  return offer(owner.request, identified.proof, metadata);
}

export async function verifyExternal(owner: Owner, row: Installation, expected: string) {
  const { id, path } = row.program;
  if (!path || !updatableTools.has(id)) return false;
  const { proof } = await identifyTool(owner, id, path);
  return (
    !!proof &&
    proof.observed_version === expected &&
    installationFingerprint(id, path, proof) === row.evidence
  );
}

export const hasExternalSource = (p: Installation["program"]) =>
  p.category === "program" && (!!p.ownCommand || (!!p.path && updatableTools.has(p.id)));

/**
 * Information only: a user's own Copilot can be offered a version this bigbud has not been tested
 * with. The offer, consent and automatic updates are unchanged.
 */
export function copilotCompatibilityNote(offered: string | null): string | null {
  return offered && offered !== COPILOT_RUNTIME_VERSION
    ? `bigbud is tested with Copilot ${COPILOT_RUNTIME_VERSION}. Copilot ${offered} may not work inside bigbud until bigbud updates. bigbud's own managed Copilot isn't affected.`
    : null;
}

export async function checkExternal(
  owner: Owner,
  row: Installation,
  manual: boolean,
  checks?: ReturnType<typeof sourceChecks>,
) {
  await refreshExternal(owner, row, manual, checks);
  if (row.program.id === "copilot")
    row.program.compatibilityNote = copilotCompatibilityNote(row.program.available);
}

async function refreshExternal(
  owner: Owner,
  row: Installation,
  manual: boolean,
  checks?: ReturnType<typeof sourceChecks>,
) {
  const p = row.program;
  if (!p.path || !hasExternalSource(p)) return;
  delete row.external;
  p.canCheck = false;
  p.canUpdate = false;
  p.canToggle = false;
  const identified = await identifyTool(owner, p.id, p.path).catch((error) => {
    if (error instanceof WorkerRefusal) return null;
    // The file moved or cannot be read right now, for example while its installer runs.
    if (isFileError(error)) return "unreadable" as const;
    throw error;
  });
  if (identified === "unreadable") {
    delete p.canCheck;
    return;
  }
  const proof = identified?.proof;
  if (!identified || !proof) {
    p.status = "Manual update";
    p.reason = reasonText(identified?.reason_code ?? "unknown_installer");
    return;
  }
  row.evidence = installationFingerprint(p.id, p.path, proof);
  p.canCheck = true;
  p.installer = identified.installer_label;
  p.installed = proof.observed_version ?? p.installed;
  p.restartsService = updatableTools.get(p.id)?.service ?? null;
  // Consent to automatic updates is offered only for a route that has recorded proof.
  p.canToggle = identified.update_enabled && identified.auto_install_enabled;
  p.reason = identified.update_enabled ? null : reasonText(identified.reason_code);

  let saved = await Effect.runPromise(owner.policy.read);
  if (await carryConsent(owner, row, proof, saved.items.get(p.id)?.evidence))
    saved = await Effect.runPromise(owner.policy.read);
  const previous = saved.items.get(p.id);
  const cached = previous?.evidence === row.evidence ? previous : null;
  p.available = cached?.offered ?? null;
  p.lastChecked = cached?.checked ?? null;
  p.status = p.available ? "Update available" : cached?.checked ? "Current" : "Detected";
  if (!manual && (!saved.policy.checks || !checksEnabled(saved, p.id))) return;
  const cooldown = await checks?.pending(row);
  if (!manual && cooldown && cooldown.due > Date.now()) {
    p.nextCheck = cooldown.due;
    p.status = "Check postponed";
    return;
  }
  if (
    !manual &&
    !cooldown &&
    cached?.checked &&
    // An offer lives only in memory, so an updatable tool is asked again after a restart.
    !(cached.offered && identified.update_enabled) &&
    intervalPending(cached.checked, saved.policy.intervalDays)
  )
    return;

  let transient = false;
  const offered = await currentOffer(owner, identified).catch((error) => {
    transient = error instanceof ReleaseSourceUnavailable;
    if (transient || error instanceof WorkerRefusal) return null;
    throw error;
  });
  if (!offered) {
    if (checks) p.nextCheck = await checks.postpone(row, saved.policy, transient);
    p.status = "Check unavailable";
    p.reason = p.available
      ? "Could not refresh. Showing the last verified offer."
      : "Could not verify the latest version.";
    return;
  }
  if (cooldown) await checks?.clear(row);
  p.lastChecked = Date.now();
  p.available = offered.status === "available" ? (offered.candidate?.version ?? null) : null;
  applyOffer(row, identified, proof, offered);
  await Effect.runPromise(
    owner.policy.checkedOffer(p.id, row.evidence, p.available, previous?.evidence),
  );
}

function applyOffer(
  row: Installation,
  identified: Identified,
  proof: InstallationProof,
  offered: Offered,
) {
  const p = row.program;
  if (offered.status === "available" && offered.candidate) {
    p.status = "Update available";
    if (!identified.update_enabled) return;
    p.canUpdate = true;
    row.external = {
      proof,
      candidate: offered.candidate,
      command: identified.command,
      installerLabel: identified.installer_label,
      autoInstall: identified.auto_install_enabled,
    };
    return;
  }
  p.status = "Current";
  if (offered.status === "current") return;
  p.canToggle = false;
  p.status = offered.status === "pinned" ? "Pinned" : "Check only";
  p.reason =
    offered.status === "pinned"
      ? "The original installer has pinned this version."
      : reasonText(
          offered.status === "updates_disabled" ? "updates_disabled" : offered.reason_code,
        );
}

/** The launcher bigbud would run today; an update never follows a launcher that moved. */
export const launcherUnchanged = (id: string, path: string) =>
  ["gh", "pdftotext", "tesseract"].includes(id) ? resolveCommandPath(id) === path : true;
