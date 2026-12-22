import { checkOhMyPi } from "./external.ohMyPi.ts";
import { inventoryProbe, applyOwnership } from "./ownership.ts";
import type { sourceChecks } from "./checks.ts";
import { checksEnabled, intervalPending } from "./policy.ts";
import { realpath } from "node:fs/promises";
import { join } from "node:path";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import { resolveCommandPath } from "../utils/commandPath.ts";
import { fingerprint, type Installation } from "./inventory.ts";
import type { Owner } from "./owner.ts";

const formulae = new Map([
  ["gh", ["git_hub_cli", "gh"]],
  ["pdftotext", ["poppler", "poppler"]],
  ["tesseract", ["tesseract", "tesseract"]],
]);
const casks = new Map([
  ["codex", ["codex", "codex"]],
  ["claudeAgent", ["claude_code", "claude-code", "claude-code@latest"]],
  ["devin", ["devin", "devin"]],
]);
const packages = new Map([
  ["pi", ["pi", "@earendil-works/pi-coding-agent"]],
  ["codex", ["codex", "@openai/codex"]],
  ["claudeAgent", ["claude_code", "@anthropic-ai/claude-code"]],
  ["copilot", ["copilot", "@github/copilot"]],
]);
const result = Schema.decodeUnknownSync(
  Schema.Struct({
    owner_generation: Schema.Literal(1),
    outcome: Schema.Struct({ kind: Schema.String, data: Schema.Unknown }),
  }),
);
const proofSchema = Schema.Struct({
  observed_version: Schema.String,
  source: Schema.NullOr(Schema.String),
  manager_identity: Schema.String,
  package_id: Schema.String,
  evidence_digest: Schema.String,
  installation_id: Schema.String,
  ownership_proof: Schema.String,
});
const candidateSchema = Schema.Struct({
  candidates: Schema.Array(
    Schema.Struct({
      version: Schema.String,
      digest: Schema.String,
      pinned: Schema.optional(Schema.Boolean),
    }),
  ),
});
const call = async (owner: Owner, action: string, input: unknown) =>
  result(await owner.request({ protocol_version: 1, owner_generation: 1, action, input })).outcome;
async function registryMetadata(url: string) {
  const response = await fetch(url, {
    redirect: "error",
    signal: AbortSignal.timeout(6000),
    credentials: "omit",
  });
  if (response.status === 429 || response.status >= 500)
    throw new Error("Temporary registry failure");
  if (!response.ok || !response.body) return null;
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > 40000) return null;
      parts.push(value);
    }
  } finally {
    await reader.cancel();
  }
  return Buffer.concat(parts).toString("utf8");
}
async function discover(owner: Owner, id: string, path: string) {
  const canonical = await realpath(path);
  const formula = formulae.get(id);
  const tool = formula?.[0] ?? packages.get(id)?.[0];
  const secondary = tool ? inventoryProbe(canonical, path, tool) : undefined;
  if (secondary !== undefined)
    return secondary ? call(owner, "inspect_ownership", secondary) : null;
  if (formula) {
    const prefix = ["/opt/homebrew", "/usr/local", "/home/linuxbrew/.linuxbrew"].find((root) =>
      canonical.startsWith(`${root}/Cellar/${formula[1]}/`),
    );
    if (!prefix) return null;
    if (id === "pdftotext") {
      const renderer = resolveCommandPath("pdftoppm");
      if (!renderer || (await realpath(renderer)) !== join(canonical, "..", "pdftoppm"))
        return null;
    }
    const manager = await realpath(join(prefix, "bin/brew"));
    return call(owner, "discover_homebrew", {
      installation_id: id,
      tool: formula[0],
      launcher_path: path,
      manager_path: manager,
      prefix,
      formula: formula[1],
      channel: "stable",
      pinned: false,
    });
  }
  const cask = casks.get(id);
  if (cask) {
    for (const prefix of ["/opt/homebrew", "/usr/local"]) {
      if (!canonical?.startsWith(`${prefix}/Caskroom/`)) continue;
      const token = canonical.slice(prefix.length + "/Caskroom/".length).split("/")[0];
      if (!token || !cask.slice(1).includes(token)) return null;
      return call(owner, "discover_cask", { tool: cask[0], token, launcher_path: path, prefix });
    }
  }
  const npm = packages.get(id);
  const manager = npm ? resolveCommandPath("npm") : null;
  if (!npm || !manager) return null;
  return call(owner, "discover_npm", { tool: npm[0], launcher_path: path, manager_path: manager });
}
export interface ExternalPlan {
  proof: typeof proofSchema.Type;
  candidate: (typeof candidateSchema.Type)["candidates"][number];
}
function installationFingerprint(id: string, path: string, proof: ExternalPlan["proof"]) {
  return fingerprint(
    id,
    path,
    proof.manager_identity,
    proof.package_id,
    proof.source,
    proof.ownership_proof,
  );
}

export async function verifyExternal(owner: Owner, row: Installation, expected: string) {
  const { id, path } = row.program;
  if (!path || !formulae.has(id) || resolveCommandPath(id) !== path) return false;
  const fresh = await discover(owner, id, path);
  if (
    fresh?.kind !== "installation_discovered" ||
    !Schema.is(proofSchema)(fresh.data) ||
    fresh.data.observed_version !== expected ||
    installationFingerprint(id, path, fresh.data) !== row.evidence
  )
    return false;
  const result = await call(owner, "verify_formula", fresh.data);
  return (
    result.kind === "installed" &&
    Schema.is(Schema.Struct({ version: Schema.String }))(result.data) &&
    result.data.version === expected &&
    resolveCommandPath(id) === path
  );
}

export function hasExternalSource(p: Installation["program"]) {
  return (
    !!p.path &&
    p.category === "program" &&
    (p.id === "ohMyPi" || formulae.has(p.id) || packages.has(p.id) || casks.has(p.id))
  );
}

export async function checkExternal(
  owner: Owner,
  row: Installation,
  manual: boolean,
  checks?: ReturnType<typeof sourceChecks>,
) {
  const p = row.program;
  if (!p.path || !hasExternalSource(p)) return;
  if (p.id === "ohMyPi") return checkOhMyPi(owner, row, manual, checks);
  const discovered = await discover(owner, p.id, p.path).catch(() => null);
  if (discovered?.kind === "ownership_record") return applyOwnership(row, discovered.data);
  if (discovered?.kind !== "installation_discovered" || !Schema.is(proofSchema)(discovered.data))
    return;
  const proof = discovered.data;
  const cask = proof.ownership_proof === "homebrew_cask_receipt_v1";
  if (cask && !casks.get(p.id)?.slice(1).includes(proof.package_id)) return;
  const npm = cask ? undefined : packages.get(p.id);
  if (!npm && !cask && !formulae.has(p.id)) return;
  const advisory = cask || !!npm;
  if (npm && proof.package_id !== npm[1]) return;
  const noLock =
    npm && proof.source === null && proof.ownership_proof === "npm_global_install_unknown_v1";
  if (
    npm &&
    !noLock &&
    (proof.source !== "https://registry.npmjs.org/" ||
      proof.ownership_proof !== "npm_global_install_lock_v1")
  ) {
    p.reason = "The global package record is inconsistent. Check its original installer.";
    p.status = "Ownership unverified";
    return;
  }
  if (!npm && !proof.source) return;
  row.evidence = installationFingerprint(p.id, p.path, proof);
  if (advisory)
    row.evidence = fingerprint(row.evidence, proof.evidence_digest, proof.observed_version);
  p.canCheck = true;
  p.installer = noLock
    ? "Global package (unverified)"
    : cask
      ? `Homebrew cask (${proof.package_id})`
      : npm
        ? "Global npm"
        : "Homebrew";
  p.installed = proof.observed_version;
  p.reason = "Only verified, isolated upgrades can run automatically.";
  const saved = await Effect.runPromise(owner.policy.read);
  const previous = saved.items.get(p.id);
  const cached = previous?.evidence === row.evidence ? previous : null;
  p.available = cached?.offered ?? null;
  p.lastChecked = cached?.checked ?? null;
  if (advisory) {
    p.status = p.available ? "Update available" : "Check only";
    p.reason = noLock
      ? "Public npm release information only. The original source is unverified; automatic updates are disabled."
      : cask
        ? "Check only. Update this exact cask through Homebrew."
        : "Global npm updates are check only. Use the original installer to update.";
  } else if (formulae.has(p.id)) {
    delete row.external;
    p.canUpdate = false;
    p.status = p.available ? "Update available" : cached?.checked ? "Current" : "Detected";
    p.canToggle = true;
    p.reason = "Automatic updates require an isolated, unpinned Homebrew upgrade.";
  }
  if (!manual && (!saved.policy.checks || !checksEnabled(saved, p.id))) return;
  const cooldown = await checks?.pending(row);
  if (
    !manual &&
    !cooldown &&
    previous?.checked &&
    previous.evidence === row.evidence &&
    (advisory || !previous.offered) &&
    intervalPending(previous.checked, saved.policy.intervalDays)
  )
    return;
  if (!manual && cooldown && cooldown.due > Date.now()) {
    p.nextCheck = cooldown.due;
    p.status = "Check postponed";
    return;
  }
  const url = cask
    ? `https://formulae.brew.sh/api/cask/${proof.package_id}.json`
    : npm?.[1]
      ? `https://registry.npmjs.org/${npm[1].replace("/", "%2F")}/latest`
      : null;
  let transient = false;
  const metadata = url
    ? await registryMetadata(url).catch(() => {
        transient = true;
        return null;
      })
    : null;
  const unavailable = async () => {
    if (checks) p.nextCheck = await checks.postpone(row, saved.policy, transient);
    p.status = "Check unavailable";
    p.reason = p.available
      ? "Could not refresh. Showing the last verified offer."
      : "Could not verify the latest version.";
  };
  if (advisory && !metadata) return unavailable();
  const reply = await call(owner, "candidate", { installation: proof, metadata });
  if (reply.kind !== "versions" || !Schema.is(candidateSchema)(reply.data)) {
    return unavailable();
  }
  if (cooldown) await checks?.clear(row);
  const candidate = reply.data.candidates[0];
  p.lastChecked = Date.now();
  if (!candidate) {
    p.available = null;
    p.status = advisory ? "Check only" : "Current";
  }
  if (candidate) {
    p.available = candidate.version;
    p.status = "Update available";
    if (candidate.pinned) {
      p.status = "Pinned";
      p.reason = "The original installer has pinned this version.";
      p.canToggle = false;
    } else if (formulae.has(p.id) && !advisory) {
      row.external = { proof, candidate };
      p.canToggle = true;
      p.canUpdate = true;
      p.reason = null;
    }
  }
  await Effect.runPromise(
    owner.policy.checkedOffer(p.id, row.evidence, p.available, previous?.evidence),
  );
}
export async function upgradeExternal(
  owner: Owner,
  row: Installation,
  valid: () => Promise<boolean>,
  operationId: string,
) {
  const plan = row.external;
  if (
    !plan ||
    !formulae.has(row.program.id) ||
    row.program.path !== resolveCommandPath(row.program.id)
  )
    return "deferred";
  if (!(await owner.reserve(operationId))) return "deferred";
  try {
    if (!(await valid())) return "deferred";
    const outcome = await call(owner, "execute", {
      plan: {
        installation: plan.proof,
        candidate: plan.candidate,
        expected_evidence_digest: plan.proof.evidence_digest,
        attempt: 1,
      },
      grant: {
        authorized: true,
        installation_id: plan.proof.installation_id,
        candidate_digest: plan.candidate.digest,
        grant_generation: 1,
      },
    });
    if (outcome.kind === "execution_rejected") {
      owner.external.delete(row.program.id);
      row.program.canUpdate = false;
      row.program.status = "Recheck required";
      row.program.reason =
        "The installer could not confirm an isolated upgrade. Check again before retrying.";
      delete row.external;
      return "rejected";
    }
    if (outcome.kind !== "installed" || !(await verifyExternal(owner, row, plan.candidate.version)))
      return "uncertain";
    await Effect.runPromise(owner.policy.checkedOffer(row.program.id, row.evidence, null));
    row.program.installed = plan.candidate.version;
    row.program.available = null;
    row.program.canUpdate = false;
    row.program.status = "Current";
    row.program.lastChecked = Date.now();
    delete row.external;
    return "verified";
  } finally {
    await owner.release();
  }
}
