import { execFile } from "node:child_process";
import { cp, mkdir, realpath, symlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { providers } from "./qualification.fixtures.ts";
import { verifyReceipt, withSandbox } from "./qualification.ts";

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
      return verifyReceipt(request, prefix, provider, manager, version);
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
