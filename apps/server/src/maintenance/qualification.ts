import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { nativeWorker, type NativeRequest } from "../delivery/native.ts";
import {
  discovery,
  feed,
  fixture,
  providers,
  type Provider,
  type Manager,
} from "./qualification.fixtures.ts";

export const repo = fileURLToPath(new URL("../../../../", import.meta.url));
const launcher = `#!/bin/sh
set -eu
exec /usr/bin/env -i HOME="$PWD/home" TMPDIR="$PWD/tmp" PATH=/nonexistent /usr/bin/sandbox-exec -D WORKER="$PWD/worker" -D PREFIX="$PWD/prefix" -f "$PWD/profile.sb" "$PWD/worker" "$@"
`;
export async function issue(request: NativeRequest, action: Record<string, unknown>) {
  const reply = (await request({ protocol_version: 1, owner_generation: 1, ...action })) as {
    outcome: { kind: string; data: Record<string, unknown> };
  };
  return reply.outcome;
}
export async function verifyReceipt(
  request: NativeRequest,
  prefix: string,
  provider: Provider,
  manager: Manager,
  version: string,
) {
  const proof = await issue(request, discovery(prefix, provider, manager));
  if (proof.kind !== "installation_discovered")
    throw new Error(`Native ${manager} discovery rejected the selected layout`);
  if (proof.data.observed_version !== version) throw new Error("Installed version mismatch");
  if (proof.data.package_id !== (manager === "npm" ? provider.package : provider.token))
    throw new Error("Package identity mismatch");
  if (proof.data.installer !== (manager === "npm" ? "global_npm" : "homebrew_cask"))
    throw new Error("Installer identity mismatch");
  if (proof.data.prefix !== prefix) throw new Error("Canonical prefix mismatch");
  if (proof.data.pinned !== false)
    throw new Error("Installation pinned or missing trusted source provenance");
  if (proof.data.source !== (manager === "npm" ? "https://registry.npmjs.org/" : "homebrew/cask"))
    throw new Error("Installer source mismatch");
  return {
    mode: "guest-receipt",
    tool: provider.bin,
    manager,
    version,
    platform: process.platform,
    arch: process.arch,
    source: proof.data.source,
    package: proof.data.package_id,
    managerDigest: proof.data.manager_identity,
    evidenceDigest: proof.data.evidence_digest,
    liveInstallerQualified: false,
  };
}
async function qualify(request: NativeRequest, root: string, p: Provider, manager: Manager) {
  const prefix = join(root, "prefix", manager, p.bin);
  const receipt = await fixture(prefix, p, manager);
  await verifyReceipt(request, prefix, p, manager, "1.0.0");
  const selected = discovery(prefix, p, manager);
  const proof = await issue(request, selected);
  assert.equal(
    proof.kind,
    "installation_discovered",
    `${p.tool} ${manager}: ${proof.data.message}`,
  );
  assert.equal(proof.data.installer, manager === "cask" ? "homebrew_cask" : "global_npm");
  assert.equal(proof.data.package_id, manager === "cask" ? p.token : p.package);
  assert.equal(proof.data.observed_version, "1.0.0");
  const check = (metadata: string) =>
    issue(request, { action: "candidate", input: { installation: proof.data, metadata } });
  const current = await check(feed(p, manager, "1.0.0"));
  assert.equal(current.kind, "versions");
  assert.deepEqual(current.data.candidates, []);
  const metadata = feed(p, manager, "2.0.0");
  const update = await check(metadata);
  assert.equal(update.kind, "versions");
  assert.ok(update.data.disabled_reason);
  const candidates = update.data.candidates;
  assert.ok(Array.isArray(candidates) && candidates.length === 1);
  const [candidate] = candidates;
  assert.equal(candidate.version, "2.0.0");
  const wrong = providers.find((item) => item.tool !== p.tool);
  assert.ok(wrong);
  assert.equal((await check(feed(wrong, manager, "2.0.0"))).kind, "error");
  const denied = await issue(request, {
    action: "execute",
    input: {
      plan: {
        installation: proof.data,
        candidate,
        expected_evidence_digest: proof.data.evidence_digest,
        attempt: 1,
      },
      grant: {
        authorized: true,
        installation_id: proof.data.installation_id,
        candidate_digest: candidate.digest,
        grant_generation: 1,
      },
    },
  });
  assert.equal(denied.kind, "execution_rejected");
  await writeFile(receipt, "{}");
  assert.equal((await check(metadata)).kind, "error");
  return {
    tool: p.tool,
    manager,
    installed: "1.0.0",
    offered: "2.0.0",
    wrongPackageRejected: true,
    executionRejected: true,
    staleReceiptRejected: true,
  };
}
export async function withSandbox<T>(
  assets: { worker: string; profile: string },
  guestPrefix: "/opt/homebrew" | "/usr/local" | null,
  run: (request: NativeRequest, root: string) => Promise<T>,
) {
  if (process.platform !== "darwin") throw new Error("This isolation profile requires macOS.");
  const base = process.env.CLAUDE_JOB_DIR ? join(process.env.CLAUDE_JOB_DIR, "tmp") : tmpdir();
  const root = await mkdtemp(join(await realpath(base), "bigbud-qualification-"));
  const workerPath = join(root, "worker");
  const script = join(root, "launch");
  const worker = nativeWorker("bigbud-maintenance", async () => script);
  try {
    for (const name of ["prefix", "tmp", "home"]) await mkdir(join(root, name), { mode: 0o700 });
    await copyFile(assets.worker, workerPath);
    await chmod(workerPath, 0o500);
    const profile = await readFile(assets.profile);
    await writeFile(join(root, "profile.sb"), profile, { mode: 0o400, flag: "wx" });
    await writeFile(script, guestPrefix ? launcher.replace("$PWD/prefix", guestPrefix) : launcher, {
      mode: 0o500,
      flag: "wx",
    });
    return await run(worker.request, root);
  } finally {
    worker.close();
    await rm(root, { recursive: true, force: true });
  }
}

export const localAssets = {
  worker: join(repo, "target/debug/bigbud-maintenance"),
  profile: join(repo, "scripts/maintenance-qualification.sb"),
};
export async function runQualification(assets = localAssets) {
  return withSandbox(assets, null, async (request, root) => {
    const outside = join(root, "outside");
    await fixture(outside, providers[0], "cask");
    assert.equal(
      (await issue(request, discovery(outside, providers[0], "cask"))).kind,
      "error",
      "sandbox exposed a sibling prefix",
    );
    const cases = [];
    for (const provider of providers)
      for (const manager of ["npm", "cask"] as const)
        cases.push(await qualify(request, root, provider, manager));
    return {
      mode: "offline-fixtures",
      platform: process.platform,
      arch: process.arch,
      workerSha256: createHash("sha256")
        .update(await readFile(join(root, "worker")))
        .digest("hex"),
      profileSha256: createHash("sha256")
        .update(await readFile(join(root, "profile.sb")))
        .digest("hex"),
      siblingPrefixDenied: true,
      cases,
      liveInstallerQualified: false,
    };
  });
}
