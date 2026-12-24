/**
 * Cua Driver contract harness. Running it downloads and EXECUTES the native
 * Driver for `--version`; it needs explicit approval every time. The default
 * mode only compares against `scripts/fixtures/cua-driver/<version>/<platform>-<arch>/`
 * and writes nothing to the repository; `--record` creates that folder's files
 * and refuses to overwrite any of them.
 */
import * as ChildProcess from "node:child_process";
import * as Crypto from "node:crypto";
import * as FS from "node:fs";
import * as FSP from "node:fs/promises";
import * as Path from "node:path";

import {
  cuaDriverStateEnvironment,
  makeCuaDriverChildEnvironment,
} from "@bigbud/shared/cua-driver/childEnvironment";
import {
  cuaDriverEmbeddedEnvironment,
  cuaDriverHonoursPidFile,
  cuaDriverMcpArguments,
  cuaDriverServeArguments,
} from "@bigbud/shared/cua-driver/invocation";
import { CUA_DRIVER_REPOSITORY, selectCuaDriverRelease } from "@bigbud/shared/cua-driver/release";

import { downloadGitHubReleaseAsset } from "./lib/github-release-asset.ts";
import {
  cuaDriverContractHostTarget,
  parseCuaDriverContractArgs,
} from "./verify-cua-driver-contract.args.ts";
import {
  CONTRACT_REQUEST_TIMEOUT_MS,
  ContractRpcClient,
} from "./verify-cua-driver-contract.client.ts";
import {
  assertContractRecordTargetsFree,
  buildContractFixtureFiles,
  compareContractFixtures,
  contractFixtureNames,
  nodeContractFixtureFs,
  recordContractFixtures,
} from "./verify-cua-driver-contract.fixtures.ts";
import { assertBinaryVersion, contractPolicyFor } from "./verify-cua-driver-contract.outcomes.ts";
import { cuaDriverContractRecordDir } from "./verify-cua-driver-contract.paths.ts";
import {
  createContractPrivateDirectory,
  drainContractChild,
  runContractCommand,
  runContractCommandOrThrow,
  stopContractChildrenThenCleanup,
  waitForContractDaemon,
  type ContractChild,
} from "./verify-cua-driver-contract.process.ts";
import { runCuaDriverContractSequence } from "./verify-cua-driver-contract.sequence.ts";

const ROOT = Path.resolve(import.meta.dirname, "..");
const CONTRACT_HOST_BUNDLE_ID = "ai.bigbud.desktop.contract-test";

async function main(argv: ReadonlyArray<string>): Promise<number> {
  const { version, record } = parseCuaDriverContractArgs(argv);
  const { platform, arch } = cuaDriverContractHostTarget(process.platform, process.arch);
  // Resolves the release's shared policy profile before anything is downloaded or run.
  const policy = contractPolicyFor(version);
  const selection = selectCuaDriverRelease(version, platform, arch);
  const outputDir = cuaDriverContractRecordDir(ROOT, version, platform, arch);
  if (record) {
    // Fail before any download; recordContractFixtures checks again right before writing.
    await assertContractRecordTargetsFree(
      outputDir,
      Object.values(contractFixtureNames(platform)),
      nodeContractFixtureFs,
    );
  }

  const run = createContractPrivateDirectory();
  const archivePath = Path.join(run.directory, selection.artifact.archiveName);
  const extractDir = Path.join(run.directory, "extract");
  const policyPath = Path.join(run.directory, "bigbud.yaml");
  const children: Array<ContractChild> = [];
  try {
    await downloadGitHubReleaseAsset(
      {
        repository: CUA_DRIVER_REPOSITORY,
        tag: selection.tag,
        assetName: selection.artifact.archiveName,
      },
      archivePath,
      { log: (message) => console.warn(message) },
    );
    const digest = Crypto.createHash("sha256")
      .update(await FSP.readFile(archivePath))
      .digest("hex");
    if (digest !== selection.artifact.sha256) {
      throw new Error(`Cua Driver ${version} artifact checksum mismatch.`);
    }
    await FSP.mkdir(extractDir, { mode: 0o700 });
    if (platform === "win32") {
      await runContractCommandOrThrow(
        "powershell.exe",
        [
          "-NoProfile",
          "-Command",
          "Expand-Archive",
          "-LiteralPath",
          archivePath,
          "-DestinationPath",
          extractDir,
          "-Force",
        ],
        undefined,
        CONTRACT_REQUEST_TIMEOUT_MS,
      );
    } else {
      await runContractCommandOrThrow(
        "tar",
        ["-xf", archivePath, "-C", extractDir],
        undefined,
        CONTRACT_REQUEST_TIMEOUT_MS,
      );
    }
    const binaryPath = Path.join(extractDir, ...selection.artifact.binaryPath);
    await FSP.writeFile(policyPath, policy.yaml, { mode: 0o600 });
    const env = makeCuaDriverChildEnvironment(process.env, {
      CUA_DRIVER_POLICY_FILE: policyPath,
      ...cuaDriverStateEnvironment(run.stateHome),
      ...cuaDriverEmbeddedEnvironment(run.endpoint, CONTRACT_HOST_BUNDLE_ID),
    });
    const binaryVersion = await runContractCommandOrThrow(
      binaryPath,
      ["--version"],
      env,
      CONTRACT_REQUEST_TIMEOUT_MS,
    );
    assertBinaryVersion(binaryVersion, version);
    const manifest = JSON.parse(
      await runContractCommandOrThrow(binaryPath, ["manifest"], env, CONTRACT_REQUEST_TIMEOUT_MS),
    ) as unknown;

    const daemon = ChildProcess.spawn(
      binaryPath,
      [
        ...cuaDriverServeArguments(
          run.endpoint,
          CONTRACT_HOST_BUNDLE_ID,
          cuaDriverHonoursPidFile(version) ? { pidFile: run.pidFile } : {},
        ),
        "--no-permissions-gate",
        "--no-overlay",
      ],
      { env, stdio: ["ignore", "pipe", "pipe"], shell: false },
    );
    children.push(daemon);
    const daemonOutput = drainContractChild(daemon, { drainStdout: true });
    await waitForContractDaemon({
      daemon,
      deadlineAt: Date.now() + CONTRACT_REQUEST_TIMEOUT_MS,
      stderrTail: daemonOutput.stderrTail,
      status: async (timeoutMs) =>
        (await runContractCommand(binaryPath, ["status", "--socket", run.endpoint], env, timeoutMs))
          .code === 0,
    });

    const proxy = ChildProcess.spawn(
      binaryPath,
      [...cuaDriverMcpArguments(run.endpoint, CONTRACT_HOST_BUNDLE_ID)],
      { env, stdio: ["pipe", "pipe", "pipe"], shell: false },
    );
    // The proxy is stopped before the daemon it talks to.
    children.unshift(proxy);
    const proxyOutput = drainContractChild(proxy, { drainStdout: false });
    const client = new ContractRpcClient(proxy);
    const captures = await runCuaDriverContractSequence(
      client,
      policy,
      `bigbud-contract-${Crypto.randomUUID()}`,
    ).catch((error: unknown) => {
      const tail = `${proxyOutput.stderrTail()} ${daemonOutput.stderrTail()}`.trim();
      throw new Error(`${error instanceof Error ? error.message : String(error)} ${tail}`.trim());
    });

    const files = buildContractFixtureFiles({
      version,
      platform,
      arch,
      binaryVersion,
      manifest,
      artifactSha256: digest,
      captures,
      privatePaths: [FS.realpathSync(run.directory), run.directory],
    });
    if (record) {
      for (const path of await recordContractFixtures(outputDir, files, nodeContractFixtureFs)) {
        console.log(`RECORDED ${Path.relative(ROOT, path)}`);
      }
      return 0;
    }
    const comparison = await compareContractFixtures(outputDir, files, nodeContractFixtureFs);
    console.log(`Comparing against ${Path.relative(ROOT, outputDir)}`);
    for (const line of comparison.report) console.log(line);
    return comparison.ok ? 0 : 1;
  } finally {
    await stopContractChildrenThenCleanup(children, async () => {
      if (platform !== "win32") await FSP.rm(run.endpoint, { force: true });
      await FSP.rm(run.directory, { recursive: true, force: true });
    });
  }
}

if (import.meta.main) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
