/**
 * In-place upgrade of a running local terminal host. At startup, before any terminal connects,
 * a host left by an older app version is asked to become the staged build: its process, epoch
 * and shells stay. Whatever goes wrong, the host that answers afterwards is used as it is.
 *
 * @module localTerminalHost.upgrade
 */
import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { promisify } from "node:util";

import { TERMINAL_HOST_UPGRADE_CAPABILITY } from "../remote-agent/remoteAgentProtocol.terminalHost.ts";
import { supportsLocalTerminalHostCapabilities } from "./localTerminalHost.adopt.ts";
import type { StagedLocalTerminalHostBinary } from "./localTerminalHost.binary.ts";
import { localTerminalHostEnvironment } from "./localTerminalHost.launch.ts";
import type { LocalTerminalHostGenerationPaths } from "./localTerminalHost.paths.ts";
import type { LocalTerminalHostProbe } from "./localTerminalHost.probe.ts";

/** Longer than the upgrade command's own limits together, so its answer always arrives first. */
const UPGRADE_TIMEOUT_MS = 65_000;
const OUTCOME = /^(?:upgrade-(?:complete|current|unsupported)|upgrade-refused\t[a-z-]{1,64})$/;

export type LocalTerminalHostUpgrade = (input: {
  readonly binaryPath: string;
  readonly generation: LocalTerminalHostGenerationPaths;
}) => Promise<string>;

/** Off unless `BIGBUD_TERMINAL_HOST_UPGRADE=1`, until the signed macOS app has been checked. */
export function localTerminalHostUpgradeEnabled(
  environment: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): boolean {
  return platform !== "win32" && environment.BIGBUD_TERMINAL_HOST_UPGRADE === "1";
}

/** `<staged> --upgrade-supervisor`; resolves to its outcome line without the `upgrade-` prefix. */
export async function upgradeLocalTerminalHost(
  input: Parameters<LocalTerminalHostUpgrade>[0],
  run: (
    file: string,
    args: string[],
    options: { cwd: string; env: NodeJS.ProcessEnv; timeout: number; encoding: "utf8" },
  ) => Promise<{ stdout: string }> = promisify(execFile),
): Promise<string> {
  const { stdout } = await run(input.binaryPath, ["--upgrade-supervisor"], {
    cwd: homedir(),
    env: localTerminalHostEnvironment(process.env, input.generation.statePath),
    timeout: UPGRADE_TIMEOUT_MS,
    encoding: "utf8",
  });
  const outcome = stdout.trimEnd();
  if (!OUTCOME.test(outcome)) throw new Error("The terminal host upgrade gave no valid outcome.");
  return outcome.slice("upgrade-".length).replace("\t", ": ");
}

/** Probes one host, upgrading it first when it runs another build and can replace itself. */
export async function probeUpgradedLocalTerminalHost(input: {
  readonly generation: LocalTerminalHostGenerationPaths;
  readonly probe: () => Promise<LocalTerminalHostProbe>;
  readonly upgrade: LocalTerminalHostUpgrade | undefined;
  readonly stage: () => Promise<StagedLocalTerminalHostBinary>;
  readonly verifyStaged: (staged: StagedLocalTerminalHostBinary) => Promise<void>;
  readonly log: (message: string, detail?: Record<string, unknown>) => void;
}): Promise<LocalTerminalHostProbe> {
  const { generation, upgrade } = input;
  const probe = await input.probe();
  if (
    !upgrade ||
    probe.kind !== "hello" ||
    !supportsLocalTerminalHostCapabilities(probe.hello, [TERMINAL_HOST_UPGRADE_CAPABILITY])
  )
    return probe;
  let outcome: string;
  try {
    const staged = await input.stage();
    if (staged.check.buildDigest === probe.hello.buildDigest) return probe;
    await input.verifyStaged(staged);
    outcome = await upgrade({ binaryPath: staged.path, generation });
  } catch (cause) {
    outcome = `failed: ${cause instanceof Error ? cause.message : String(cause)}`;
  }
  input.log("Local terminal host upgrade finished.", { generation: generation.name, outcome });
  // The host itself says what it runs now, whatever the outcome line claims.
  return input.probe();
}
