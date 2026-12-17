import { stageClaudeNative } from "./qualification.claude.ts";
import { validateCaskDryRun, verifyLauncherHealth } from "./qualification.health.ts";
export { validateCaskDryRun } from "./qualification.health.ts";
import { createHash } from "node:crypto";
import type { NativeRequest } from "../delivery/native.ts";
import { registryArchive, verifyInstalledBytes } from "./qualification.registry.ts";
import { execFile } from "node:child_process";
import { cp, mkdir, realpath, symlink, lstat, readFile } from "node:fs/promises";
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
  if (manager === "cask") {
    if (from && !exact.test(from))
      throw new Error("A cask base must be an exact previously installed version");
    if (from && ordinal(to) <= ordinal(from))
      throw new Error("Target must be newer than the cask base");
    return { manager, provider, ...(from ? { from } : {}), to } as const;
  }
  if (manager !== "npm" || !exact.test(from)) throw new Error("npm requires two exact versions");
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
  if (manager === "cask") {
    const temp = process.env.RUNNER_TEMP;
    if (!temp) throw new Error("Missing runner evidence directory");
    const mode = process.env.CASK_MODE;
    if (mode !== "upgrade" && mode !== "staged")
      throw new Error("Missing cask upgrade or staged qualification mode");
    const checked = verifyCaskContinuity(
      process.env,
      JSON.parse(await readFile(join(temp, "cask-info.json"), "utf8")),
      JSON.parse(await readFile(join(temp, "cask-after.json"), "utf8")),
    );
    const dryRun = await validateCaskDryRun(
      mode,
      await readFile(join(temp, "cask-dry-run.txt"), "utf8"),
      provider,
      scenario.from,
      to,
    );
    const base =
      mode === "upgrade"
        ? await verifyCaskBaseRecord(
            process.env,
            JSON.parse(await readFile(join(temp, "cask-before.json"), "utf8")),
          )
        : null;
    return withSandbox(localAssets, "/opt/homebrew", async (request) => {
      const after = await verifyReceipt(request, "/opt/homebrew", provider, manager, to);
      if (
        base &&
        (base.managerDigest !== after.managerDigest || base.evidenceDigest === after.evidenceDigest)
      )
        throw new Error("Cask installer changed or receipt did not advance");
      const launcher = await verifyLauncherHealth(
        provider,
        join("/opt/homebrew/bin", provider.bin),
        to,
      );
      return {
        mode:
          mode === "upgrade"
            ? "hosted-cask-in-place-upgrade"
            : "hosted-cask-staged-current-install",
        base,
        metadata: checked,
        dryRun,
        after,
        launcher,
        qualificationGate:
          mode === "upgrade"
            ? null
            : `Trusted previously installed official Homebrew base ${scenario.from ?? "(not supplied)"} unavailable; in-place upgrade remains unqualified`,
        liveInstallerQualified: false,
      };
    });
  }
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
      const receipt = await hostedNpmReceipt(request, prefix, provider, version, archive);
      if (provider.bin !== "claude") return receipt;
      if (process.arch !== "arm64") throw new Error("Expected a hosted ARM64 Mac");
      const native = await stageClaudeNative(prefix, version, archive);
      return { ...receipt, native };
    };
    const before = await install(scenario.from);
    const beforeHealth = await verifyLauncherHealth(
      provider,
      join(prefix, "bin", provider.bin),
      scenario.from,
    );
    const after = await install(to);
    if (
      before.managerDigest !== after.managerDigest ||
      before.evidenceDigest === after.evidenceDigest
    )
      throw new Error("Unexpected installer change or unchanged receipt");
    const launcher = await verifyLauncherHealth(provider, join(prefix, "bin", provider.bin), to);
    return {
      mode: "hosted-npm-upgrade",
      before,
      beforeHealth,
      after,
      launcher,
      liveInstallerQualified: false,
    };
  });
}

export async function hostedCaskBaseReceipt() {
  const scenario = hostedScenario(process.env);
  const from = scenario.from;
  if (scenario.manager !== "cask" || from === undefined || from === "")
    throw new Error("An exact reviewed cask base version is required for in-place qualification");
  const provider = scenario.provider;
  if (process.platform !== "darwin" || process.getuid?.() === 0)
    throw new Error("Non-root Darwin runner required");
  const workspace = process.env.GITHUB_WORKSPACE;
  if (!workspace || (await realpath(workspace)) !== (await realpath(process.cwd())))
    throw new Error("Expected the dispatched checkout");
  return withSandbox(
    {
      worker: join(workspace, "target/debug/bigbud-maintenance"),
      profile: join(workspace, "scripts/maintenance-qualification.sb"),
    },
    "/opt/homebrew",
    (request) => verifyReceipt(request, "/opt/homebrew", provider, "cask", from),
  );
}

export function verifyCaskBaseRecord(env: NodeJS.ProcessEnv, record: unknown) {
  const scenario = hostedScenario(env);
  const from = scenario.from;
  const base = record as {
    mode?: unknown;
    manager?: unknown;
    version?: unknown;
    tool?: unknown;
    package?: unknown;
    source?: unknown;
    managerDigest?: unknown;
    evidenceDigest?: unknown;
    liveInstallerQualified?: unknown;
  };
  if (
    scenario.manager !== "cask" ||
    from === undefined ||
    from === "" ||
    base?.mode !== "guest-receipt" ||
    base.manager !== "cask" ||
    base.version !== from ||
    base.tool !== scenario.provider.bin ||
    base.package !== scenario.provider.token ||
    base.source !== "homebrew/cask" ||
    typeof base.managerDigest !== "string" ||
    !/^[a-f0-9]{64}$/.test(base.managerDigest) ||
    typeof base.evidenceDigest !== "string" ||
    !/^[a-f0-9]{64}$/.test(base.evidenceDigest) ||
    base.liveInstallerQualified !== false
  )
    throw new Error("Previously installed cask base lacks exact official receipt evidence");
  return {
    version: from,
    source: base.source,
    managerDigest: base.managerDigest,
    evidenceDigest: base.evidenceDigest,
    verified: true,
  };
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
  if (typeof item.url !== "string" || !item.url.startsWith("https://") || !URL.canParse(item.url))
    throw new Error("Invalid cask download URL");
  const definitionDigest = createHash("sha256")
    .update(
      JSON.stringify([
        item.token,
        item.tap,
        item.version,
        item.url,
        item.sha256,
        item.ruby_source_checksum?.sha256 ?? null,
        item.artifacts,
      ]),
    )
    .digest("hex");
  return { definitionDigest, declaredSha256: item.sha256 as string };
}

export function verifyCaskContinuity(env: NodeJS.ProcessEnv, before: unknown, after: unknown) {
  const initial = validateCaskInfo(env, before);
  const final = validateCaskInfo(env, after);
  if (initial.definitionDigest !== final.definitionDigest)
    throw new Error("Cask definition changed during installation");
  return initial;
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
  const path = join(prefix, "lib/node_modules/.package-lock.json");
  const lock = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  const evidence = {
    registryArchiveIntegrity: integrity,
    comparedFiles: ["package.json", archive.bin],
    fullInstallationVerified: false,
  };
  if (lock) {
    if (!lock.isFile() || lock.size > 8 * 1024 * 1024 || (await realpath(path)) !== path)
      throw new Error("Invalid npm lock file");
    const parsed = JSON.parse(await readFile(path, "utf8"));
    if (parsed?.packages?.[`node_modules/${provider.package}`]?.integrity !== integrity)
      throw new Error("npm lock integrity differs from the verified archive");
    return {
      ...(await verifyReceipt(request, prefix, provider, "npm", version)),
      ...evidence,
      lockIntegrityMatched: true,
    };
  }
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
    ...evidence,
    lockIntegrityMatched: null,
    productionOwnershipVerified: false,
    liveInstallerQualified: false,
  };
}
