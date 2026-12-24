import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Effect from "effect/Effect";

import type { WorkspaceRouteSupport } from "./WorkspaceRouteSupport.ts";

/**
 * A provider sandbox launcher's qualification state on this backend (Linux
 * `crates/bigbud-linux-sandbox`, Windows `crates/bigbud-windows-sandbox`). The launcher
 * runs its own probe with its base production profile; the server only records the
 * verdict and never weakens it.
 */
export type SandboxProbeState =
  | { readonly kind: "unconfigured" }
  | { readonly kind: "pending" }
  | {
      readonly kind: "probed";
      readonly qualified: boolean;
      readonly reason: string | null;
      /** Linux only; null elsewhere. */
      readonly landlockAbi: number | null;
    };

/** One platform's state; the probe layer is its only writer outside tests. */
export function sandboxProbeCell() {
  let state: SandboxProbeState = { kind: "unconfigured" };
  return {
    get: (): SandboxProbeState => state,
    set: (next: SandboxProbeState) => {
      state = next;
    },
  };
}

const PROBE_TIMEOUT_MS = 60_000;
const MAX_OUTPUT_BYTES = 64 * 1024;
const REASON = /^[a-z][a-z-]{0,40}$/u;

const failed = (reason: string): SandboxProbeState => ({
  kind: "probed",
  qualified: false,
  reason,
  landlockAbi: null,
});

/** The last JSON line of the probe's stdout. Anything malformed is a failed probe. */
export function decodeSandboxVerdict(stdout: string): SandboxProbeState {
  const line = stdout.trim().split(/\r?\n/u).at(-1) ?? "";
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return failed("probe-invalid");
  }
  if (typeof value !== "object" || value === null) return failed("probe-invalid");
  const record = value as Record<string, unknown>;
  if (record.version !== 1 || typeof record.qualified !== "boolean") return failed("probe-invalid");
  const reason =
    typeof record.reason === "string" && REASON.test(record.reason) ? record.reason : null;
  const landlockAbi =
    typeof record.landlockAbi === "number" && Number.isSafeInteger(record.landlockAbi)
      ? record.landlockAbi
      : null;
  // A qualified verdict must carry no reason; a refusal must carry one.
  if (record.qualified === true && reason === null)
    return { kind: "probed", qualified: true, reason: null, landlockAbi };
  return failed(record.qualified === true ? "probe-invalid" : (reason ?? "probe-invalid"));
}

const run = (binary: string, args: readonly string[]) =>
  new Promise<string>((resolve) => {
    execFile(
      binary,
      [...args],
      // Nothing from this process's environment reaches the probe.
      { env: {}, timeout: PROBE_TIMEOUT_MS, maxBuffer: MAX_OUTPUT_BYTES, killSignal: "SIGKILL" },
      // A non-zero exit is an ordinary "not qualified" verdict on stdout.
      (_error, stdout) => resolve(typeof stdout === "string" ? stdout : ""),
    );
  });

/**
 * Stages the probe's targets in a disposable folder (`stage` returns the launcher's
 * arguments and may register more disposable folders with `track`), runs the installed
 * launcher once and removes every folder. Any staging or launch failure yields empty
 * output, which decodes as a failed probe.
 */
export const probeSandbox = Effect.fn("probeSandbox")(function* (
  binary: string,
  stage: (root: string, track: (folder: string) => void) => Promise<readonly string[]>,
) {
  const stdout = yield* Effect.promise(async () => {
    const folders = [await mkdtemp(join(tmpdir(), "bigbud-sandbox-probe-"))];
    try {
      return await run(binary, await stage(folders[0]!, (folder) => folders.push(folder)));
    } finally {
      await Promise.all(folders.map((folder) => rm(folder, { recursive: true, force: true })));
    }
  }).pipe(Effect.catchCause(() => Effect.succeed("")));
  return decodeSandboxVerdict(stdout);
});

/**
 * The provider route follows the launcher's probe. Even a qualified sandbox refuses
 * every provider until that provider's binary is pinned for the platform and its
 * operation suite passes. Never a weaker launcher.
 */
export function sandboxIsolationSupport(
  label: "Linux" | "Windows",
  phase: string,
  current: SandboxProbeState,
): WorkspaceRouteSupport {
  switch (current.kind) {
    case "unconfigured":
      return {
        supported: false,
        reason: "platform-unsupported",
        detail: `The ${label} sandbox launcher is not installed on this backend (phase ${phase}).`,
      };
    case "pending":
      return {
        supported: false,
        reason: "sandbox-probe-failed",
        detail: `The ${label} sandbox qualification probe has not finished yet.`,
      };
    case "probed":
      return current.qualified
        ? {
            supported: false,
            reason: "provider-unqualified",
            detail: `The ${label} sandbox qualified on this host, but no provider binary is pinned for ${label} yet (phase ${phase}).`,
          }
        : {
            supported: false,
            reason: "sandbox-probe-failed",
            detail: `The ${label} sandbox did not qualify on this host (${current.reason ?? "unknown"}).`,
          };
  }
}
