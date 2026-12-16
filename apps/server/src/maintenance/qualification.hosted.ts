import type { NativeRequest } from "../delivery/native.ts";
import { registryArchive, verifyInstalledBytes } from "./qualification.registry.ts";
import { execFile } from "node:child_process";
import { cp, mkdir, realpath, symlink, lstat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { discovery, providers, type Provider } from "./qualification.fixtures.ts";
import { issue, verifyReceipt, withSandbox } from "./qualification.ts";

const exact = /^(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})$/;
const ordinal = (version: string) =>
  version.split(".").reduce((n, part) => n * 100000000n + BigInt(part), 0n);

export function hostedScenario(env: NodeJS.ProcessEnv) {
  if (
    env.GITHUB_ACTIONS !== "true" ||
    env.RUNNER_ENVIRONMENT !== "github-hosted" ||
    env.RUNNER_OS !== "macOS" ||
    env.GITHUB_EVENT_NAME !== "workflow_dispatch"
  )
    throw new Error("Requires a manually dispatched GitHub-hosted macOS runner");
  const manager = env.INSTALLER;
  const provider = providers.find((p) => p.bin === env.PROVIDER);
  const from = env.FROM_VERSION ?? "";
  const to = env.TO_VERSION ?? "";
  if (!provider || !exact.test(to))
    throw new Error("Select a known provider and an exact target version");
  if (manager === "cask" && !from) return { manager, provider, to } as const;
  if (manager !== "npm" || !exact.test(from))
    throw new Error("npm requires two exact versions; cask requires only a target");
  if (ordinal(to) <= ordinal(from))
    throw new Error("Target must be newer than the starting version");
  return { manager, provider, from, to } as const;
}

export async function hostedReceipts() {
  const scenario = hostedScenario(process.env);
  if (process.platform !== "darwin" || process.getuid?.() === 0)
    throw new Error("Non-root Darwin runner required");
  const workspace = process.env.GITHUB_WORKSPACE;
  if (!workspace || (await realpath(workspace)) !== (await realpath(process.cwd())))
    throw new Error("Expected the dispatched checkout");
  const localAssets = {
    worker: join(workspace, "target/debug/bigbud-maintenance"),
    profile: join(workspace, "scripts/maintenance-qualification.sb"),
  };
  const { manager, provider, to } = scenario;
  if (manager === "cask")
    return withSandbox(localAssets, "/opt/homebrew", async (request) => ({
      mode: "hosted-cask-install",
      after: await verifyReceipt(request, "/opt/homebrew", provider, manager, to),
      liveInstallerQualified: false,
    }));
  return withSandbox(localAssets, null, async (request, root) => {
    const prefix = join(root, "prefix");
    const node = await realpath(process.execPath);
    const source = join(dirname(dirname(node)), "lib/node_modules/npm");
    const npm = join(prefix, "lib/node_modules/npm");
    await cp(source, npm, { recursive: true, errorOnExist: true, force: false });
    await mkdir(join(prefix, "bin"));
    const cli = join(npm, "bin/npm-cli.js");
    await symlink(cli, join(prefix, "bin/npm"));
    const install = async (version: string) => {
      const archive = await registryArchive(provider, version);
      try {
        await promisify(execFile)(
          node,
          [
            cli,
            "install",
            "--global",
            "--prefix",
            prefix,
            "--ignore-scripts",
            "--no-audit",
            "--no-fund",
            "--no-update-notifier",
            "--registry=https://registry.npmjs.org/",
            `${provider.package}@${version}`,
          ],
          {
            cwd: root,
            timeout: 180000,
            maxBuffer: 256 * 1024,
            env: {
              PATH: dirname(node),
              HOME: join(root, "home"),
              TMPDIR: join(root, "tmp"),
              npm_config_cache: join(root, "cache"),
              npm_config_userconfig: "/dev/null",
              npm_config_globalconfig: join(root, "empty.npmrc"),
            },
          },
        );
      } catch {
        throw new Error("Exact npm installation failed; no alternate manager attempted");
      }
      return hostedNpmReceipt(request, prefix, provider, version, archive);
    };
    const before = await install(scenario.from);
    const after = await install(to);
    if (
      before.managerDigest !== after.managerDigest ||
      before.evidenceDigest === after.evidenceDigest
    )
      throw new Error("Unexpected installer change or unchanged receipt");
    return { mode: "hosted-npm-upgrade", before, after, liveInstallerQualified: false };
  });
}

export function validateCaskInfo(env: NodeJS.ProcessEnv, info: unknown) {
  const scenario = hostedScenario(env);
  if (scenario.manager !== "cask") throw new Error("Expected Homebrew scenario");
  const casks = (info as { casks?: unknown })?.casks;
  if (!Array.isArray(casks) || casks.length !== 1) throw new Error("Expected exactly one cask");
  const [item] = casks;
  if (item?.token !== scenario.provider.token) throw new Error("Cask token mismatch");
  if (item.tap !== "homebrew/cask") throw new Error("Cask source tap mismatch");
  if (item.version !== scenario.to) {
    const actual =
      typeof item.version === "string" && exact.test(item.version) ? item.version : "unrecognized";
    throw new Error(`Cask feed version mismatch: expected ${scenario.to}, received ${actual}`);
  }
  if (item.disabled !== false) throw new Error("Cask disabled or status missing");
  if (typeof item.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(item.sha256))
    throw new Error("Missing or invalid cask SHA-256");
}

export async function hostedNpmReceipt(
  request: NativeRequest,
  prefix: string,
  provider: Provider,
  version: string,
  archive: Awaited<ReturnType<typeof registryArchive>>,
) {
  await verifyInstalledBytes(prefix, provider, archive);
  const { integrity } = archive;
  const lock = await lstat(join(prefix, "lib/node_modules/.package-lock.json")).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return null;
    },
  );
  if (lock)
    return {
      ...(await verifyReceipt(request, prefix, provider, "npm", version)),
      integrity,
    };
  const proof = await issue(request, discovery(prefix, provider, "npm"));
  if (proof.kind !== "installation_discovered")
    throw new Error("npm launcher or manager discovery failed");
  const data = proof.data;
  if (
    data.installer !== "global_npm" ||
    data.package_id !== provider.package ||
    data.observed_version !== version ||
    data.prefix !== prefix ||
    data.manager_path !== join(prefix, "lib/node_modules/npm/bin/npm-cli.js")
  )
    throw new Error("npm installation identity mismatch");
  if (
    data.pinned !== true ||
    data.source !== null ||
    data.ownership_proof !== "npm_global_install_unknown_v1"
  )
    throw new Error("Missing lock was not classified as unverified");
  return {
    mode: "witnessed-archive",
    version,
    tool: provider.bin,
    manager: "npm",
    managerDigest: data.manager_identity,
    evidenceDigest: data.evidence_digest,
    integrity,
    productionOwnershipVerified: false,
    liveInstallerQualified: false,
  };
}
