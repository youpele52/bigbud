import type { CuaDriverKnownVersion } from "@bigbud/shared/cua-driver/release";

import { validateCuaDriverActivation } from "./cuaDriver.activation";
import { verifyCuaDriverRuntime } from "./cuaDriver.identity";
import { assertManagedExecutable } from "./cuaDriver.install.archive";
import type { RuntimePointer } from "./cuaDriver.install.pointers";
import type { InstallTransactionStep } from "./cuaDriver.install.transaction";
import { resolveManagedPaths, resolvePrivateStateHome } from "./cuaDriver.paths";
import { runCommand } from "./cuaDriver.process";
import { resolveManagedPointer, type ResolvedComputerUseRuntime } from "./cuaDriver.runtime";

const INSTALL_COMMAND_TIMEOUT_MS = 5 * 60_000;

/**
 * The side-effecting steps of a managed install. Production uses
 * `defaultManagedInstallSteps`; tests replace them to inject failures and hangs.
 */
export interface ManagedInstallSteps {
  readonly download: (url: string, archivePath: string) => Promise<void>;
  readonly listMembers: (archivePath: string) => Promise<string[]>;
  readonly extract: (archivePath: string, extractDir: string) => Promise<void>;
  readonly assertExecutable: (binaryPath: string) => void;
  readonly verifyRuntime: (input: {
    readonly binaryPath: string;
    readonly policyPath: string;
    readonly expectedVersion: string;
    readonly stateHome: string;
  }) => Promise<unknown>;
  readonly activate: (input: {
    readonly binaryPath: string;
    readonly policyPath: string;
    readonly hostBundleId: string;
    readonly version: CuaDriverKnownVersion;
  }) => Promise<unknown>;
  /** A rollback source counts only if it resolves and its binary verifies. */
  readonly usable: (pointer: RuntimePointer) => Promise<ResolvedComputerUseRuntime | null>;
  readonly fault?: (step: InstallTransactionStep) => void;
}

function commandFailure(
  result: { readonly stdout: string; readonly stderr: string },
  fallback: string,
): Error {
  return new Error([result.stderr, result.stdout].filter(Boolean).join("\n\n") || fallback);
}

async function run(command: string, args: string[], fallback: string): Promise<string> {
  const result = await runCommand(command, args, undefined, INSTALL_COMMAND_TIMEOUT_MS);
  if (result.code !== 0) throw commandFailure(result, fallback);
  return result.stdout;
}

export function defaultManagedInstallSteps(baseDir: string): ManagedInstallSteps {
  const { versionsDir } = resolveManagedPaths(baseDir);
  return {
    download: async (url, archivePath) => {
      await run("curl", ["-fsSL", "-o", archivePath, url], "Computer Use runtime download failed.");
    },
    // bsdtar lists both the tar archives and (on Windows) the zip archives before extraction.
    listMembers: async (archivePath) =>
      (await run("tar", ["-tf", archivePath], "Computer Use runtime archive is unreadable."))
        .split(/\r?\n/)
        .filter((line) => line.length > 0),
    extract: async (archivePath, extractDir) => {
      await (process.platform === "win32"
        ? run(
            "powershell.exe",
            [
              "-NoProfile",
              "-Command",
              "Expand-Archive",
              "-LiteralPath",
              archivePath,
              "-DestinationPath",
              extractDir,
            ],
            "Computer Use runtime extraction failed.",
          )
        : run(
            "tar",
            ["-xf", archivePath, "-C", extractDir],
            "Computer Use runtime extraction failed.",
          ));
    },
    assertExecutable: (binaryPath) => assertManagedExecutable(binaryPath),
    verifyRuntime: (input) => verifyCuaDriverRuntime(input),
    activate: (input) => validateCuaDriverActivation(input),
    usable: async (pointer) => {
      const runtime = resolveManagedPointer(pointer, versionsDir);
      if (!runtime?.binaryPath) return null;
      await verifyCuaDriverRuntime({
        binaryPath: runtime.binaryPath,
        policyPath: runtime.policyPath,
        expectedVersion: runtime.verifiedVersion,
        stateHome: resolvePrivateStateHome(baseDir, runtime.verifiedVersion),
      });
      return runtime;
    },
  };
}
