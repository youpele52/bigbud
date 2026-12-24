/**
 * Passive probe of the user's `agy` (plan D1): `agy --version`, then `agy acp --help`, which
 * tells the Antigravity CLI apart from the IDE launcher of the same name. Opens no session.
 *
 * Adapted from upstream t3code `AntigravityInstallation.ts` (the version and `acp --help`
 * checks only; the managed install is left behind).
 *
 * @module AntigravityProvider.probe
 */
import { Effect, Option, Result } from "effect";
import { ChildProcessSpawner } from "effect/process";
import { makeShellSafeCommand } from "@bigbud/shared/windowsShellCommand";

import { collectStreamAsString, isCommandMissingCause } from "../../providerSnapshot.ts";
import { ANTIGRAVITY_DEFAULT_BINARY } from "../../acp/AntigravityAcpSupport.env.ts";
import { parseAntigravityVersion } from "../../acp/AntigravityAcpSupport.version.ts";
import { ANTIGRAVITY_PROBE_STEP_TIMEOUT_MS } from "./Provider.shared.ts";

export type AntigravityProbeStep = "version" | "acp-help";

export type AntigravityProbeResult =
  | { readonly _tag: "missing" }
  | { readonly _tag: "timeout"; readonly step: AntigravityProbeStep }
  | { readonly _tag: "failed"; readonly step: AntigravityProbeStep; readonly detail: string }
  | { readonly _tag: "not-cli"; readonly versionOutput: string }
  | { readonly _tag: "ok"; readonly versionOutput: string };

interface CommandOutput {
  readonly stdout: string;
  readonly stderr: string;
  readonly code: number;
}

export type AntigravityCommandRunner = (
  binaryPath: string,
  args: ReadonlyArray<string>,
) => Effect.Effect<CommandOutput, unknown>;

export const runAntigravityCommand: (
  binaryPath: string,
  args: ReadonlyArray<string>,
) => Effect.Effect<CommandOutput, unknown, ChildProcessSpawner.ChildProcessSpawner> = (
  binaryPath,
  args,
) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const child = yield* spawner.spawn(makeShellSafeCommand(binaryPath, [...args], {}));
    const [stdout, stderr, code] = yield* Effect.all(
      [
        collectStreamAsString(child.stdout),
        collectStreamAsString(child.stderr),
        child.exitCode.pipe(Effect.map(Number)),
      ],
      { concurrency: "unbounded" },
    );
    return { stdout, stderr, code };
  }).pipe(Effect.scoped);

/** The CLI's `acp --help` names its profile flags; the IDE launcher's does not. */
export function isAntigravityAcpHelp(output: CommandOutput): boolean {
  return output.code === 0 && /--gemini-dir\b/.test(`${output.stdout}\n${output.stderr}`);
}

const describe = (output: CommandOutput) =>
  (output.stderr.trim() || output.stdout.trim() || `exit code ${output.code}`).slice(0, 240);

export const probeAntigravityCli = Effect.fn("probeAntigravityCli")(function* (
  binaryPath: string | null | undefined,
  run: AntigravityCommandRunner,
): Effect.fn.Return<AntigravityProbeResult> {
  const binary = binaryPath?.trim() || ANTIGRAVITY_DEFAULT_BINARY;
  const step = (name: AntigravityProbeStep, args: ReadonlyArray<string>) =>
    run(binary, args).pipe(Effect.timeoutOption(ANTIGRAVITY_PROBE_STEP_TIMEOUT_MS), Effect.result);

  const version = yield* step("version", ["--version"]);
  if (Result.isFailure(version)) {
    return isCommandMissingCause(version.failure)
      ? { _tag: "missing" }
      : { _tag: "failed", step: "version", detail: String(version.failure).slice(0, 240) };
  }
  if (Option.isNone(version.success)) return { _tag: "timeout", step: "version" };
  const versionOutput = version.success.value;
  if (versionOutput.code !== 0) {
    return { _tag: "failed", step: "version", detail: describe(versionOutput) };
  }
  const versionText = versionOutput.stdout.trim() || versionOutput.stderr.trim();
  if (parseAntigravityVersion(versionText) === undefined) {
    return { _tag: "not-cli", versionOutput: versionText };
  }

  const help = yield* step("acp-help", ["acp", "--help"]);
  if (Result.isFailure(help)) {
    return { _tag: "failed", step: "acp-help", detail: String(help.failure).slice(0, 240) };
  }
  if (Option.isNone(help.success)) return { _tag: "timeout", step: "acp-help" };
  return isAntigravityAcpHelp(help.success.value)
    ? { _tag: "ok", versionOutput: versionText }
    : { _tag: "not-cli", versionOutput: versionText };
});
