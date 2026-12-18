import * as ChildProcess from "node:child_process";
import * as Crypto from "node:crypto";
import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";

import {
  cuaDriverStateEnvironment,
  makeCuaDriverChildEnvironment,
} from "@bigbud/shared/cua-driver/childEnvironment";
import {
  cuaDriverEmbeddedEnvironment,
  cuaDriverHonoursPidFile,
  cuaDriverServeArguments,
} from "@bigbud/shared/cua-driver/invocation";
import type { CuaDriverKnownVersion } from "@bigbud/shared/cua-driver/release";

import { parseCuaDriverHealthReport, type CuaDriverHealthReport } from "./cuaDriver.health";
import {
  openDisposableCuaDriverMcpSession,
  type CuaDriverDisposableMcpSession,
} from "./cuaDriver.mcpClient";
import { confirmCuaDriverPolicyDenial } from "./cuaDriver.policyProbe";
import { cuaDriverReleaseProfile } from "@bigbud/shared/cua-driver/policyProfile";
import { runCommand } from "./cuaDriver.process";
import {
  assertCuaDriverProcessStartAllowed,
  stopTrackedCuaDriverProcessAndWait,
  trackCuaDriverProcess,
} from "./cuaDriver.processRegistry";
import {
  readCuaDriverPidFileEvidence,
  type CuaDriverPidFileEvidence,
} from "./cuaDriver.activation.pidFile";
import { runBeforeCuaDriverDeadline } from "./cuaDriver.activation.deadline";

/** One absolute budget for status, queued initialization, health and denial. */
export const CUA_DRIVER_ACTIVATION_TIMEOUT_MS = 10_000;
/** Bounded wait for every owned child to exit before its private files are removed. */
const ACTIVATION_CLEANUP_TIMEOUT_MS = 5_000;
const STATUS_POLL_TIMEOUT_MS = 1_000;
const VALIDATION_SOCKET_DIRECTORY_PREFIX = "/tmp/bigbud-cua-validation-";

/**
 * One throwaway directory per validation run: the Unix socket (short `/tmp`
 * path), the Driver's PID file and its private state home, all removed with
 * the run so the validation daemon never touches shared Driver state.
 */
export function createCuaDriverValidationEndpoint(): {
  readonly endpoint: string;
  readonly cleanupDirectory: string;
  readonly pidFile: string;
  readonly stateHome: string;
} {
  const directory = FS.mkdtempSync(
    process.platform === "win32"
      ? Path.join(OS.tmpdir(), "bigbud-cua-validation-")
      : VALIDATION_SOCKET_DIRECTORY_PREFIX,
  );
  FS.chmodSync(directory, 0o700);
  const stateHome = Path.join(directory, "state");
  FS.mkdirSync(stateHome, { mode: 0o700 });
  return {
    endpoint:
      process.platform === "win32"
        ? `\\\\.\\pipe\\bigbud-cua-validation-${Crypto.randomUUID()}`
        : Path.join(directory, "cua.sock"),
    cleanupDirectory: directory,
    pidFile: Path.join(directory, "cua.pid"),
    stateHome,
  };
}

export interface CuaDriverActivationResult {
  /** `ok`, or degraded only by host permissions (consent can follow; writes are not ready). */
  readonly health: CuaDriverHealthReport;
  readonly pidFile: CuaDriverPidFileEvidence;
}

/**
 * Probe a freshly staged runtime on a throwaway endpoint before any pointer
 * is committed. Never promotes on timeout, malformed health, protocol or
 * policy failure, or an unconfirmed shutdown. Uses its own disposable MCP
 * client, so it cannot evict the live desktop proxy.
 */
export async function validateCuaDriverActivation(input: {
  readonly binaryPath: string;
  readonly policyPath: string;
  readonly hostBundleId: string;
  /** The staged release's version; decides the PID-file flag, never inferred from a binary. */
  readonly version: CuaDriverKnownVersion;
}): Promise<CuaDriverActivationResult> {
  assertCuaDriverProcessStartAllowed("cua-driver activation validation");
  const deadline = Date.now() + CUA_DRIVER_ACTIVATION_TIMEOUT_MS;
  const remaining = () => Math.max(1, deadline - Date.now());
  const { endpoint, cleanupDirectory, pidFile, stateHome } = createCuaDriverValidationEndpoint();
  const honoursPidFile = cuaDriverHonoursPidFile(input.version);
  const environment = makeCuaDriverChildEnvironment(process.env, {
    CUA_DRIVER_POLICY_FILE: input.policyPath,
    ...cuaDriverStateEnvironment(stateHome),
    ...cuaDriverEmbeddedEnvironment(endpoint, input.hostBundleId),
  });
  const child = trackCuaDriverProcess(
    ChildProcess.spawn(
      input.binaryPath,
      [
        ...cuaDriverServeArguments(endpoint, input.hostBundleId, honoursPidFile ? { pidFile } : {}),
        "--no-permissions-gate",
        "--no-overlay",
      ],
      { env: environment, stdio: ["ignore", "ignore", "pipe"], shell: false },
    ),
  );
  let stderrTail = "";
  child.stderr?.on("data", (chunk: Buffer | string) => {
    stderrTail = `${stderrTail}${chunk.toString()}`.slice(-4_096);
  });
  let session: CuaDriverDisposableMcpSession | null = null;

  let outcome: { ok: true; value: CuaDriverActivationResult } | { ok: false; error: unknown };
  try {
    const value = await runBeforeCuaDriverDeadline(deadline, async (signal) => {
      for (;;) {
        // Never start another process once the deadline or cleanup has begun.
        signal.throwIfAborted();
        if (child.exitCode !== null || child.signalCode !== null) {
          throw new Error(`Computer Use validation daemon exited early. ${stderrTail}`.trim());
        }
        const status = await runCommand(
          input.binaryPath,
          ["status", "--socket", endpoint],
          environment,
          Math.min(STATUS_POLL_TIMEOUT_MS, remaining()),
        );
        if (status.code === 0) break;
        if (Date.now() >= deadline) {
          throw new Error(
            `Computer Use validation daemon did not become ready. ${stderrTail}`.trim(),
          );
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      const pidFileEvidence = readCuaDriverPidFileEvidence(
        honoursPidFile ? pidFile : null,
        child.pid,
      );

      signal.throwIfAborted();
      // Strict schema and inventory checks against the staged release's own profile.
      const disposable = openDisposableCuaDriverMcpSession(
        input.binaryPath,
        endpoint,
        environment,
        {
          requiredTools: cuaDriverReleaseProfile(input.version).policy.requiredTools,
          strict: true,
          exclusive: cuaDriverReleaseProfile(input.version).advertisesOnlyAllowlist,
        },
      );
      session = disposable;
      const health = parseCuaDriverHealthReport(
        await disposable.call("health_report", {}, { timeoutMs: remaining() }),
      );
      if (health.repairRequired) {
        throw new Error(
          `Computer Use validation daemon reported an unhealthy runtime (${health.overall}).`,
        );
      }
      await confirmCuaDriverPolicyDenial((toolName, args) =>
        disposable.call(toolName, args, { timeoutMs: remaining(), allowUnadvertisedTool: true }),
      );
      return { health, pidFile: pidFileEvidence };
    });
    outcome = { ok: true, value };
  } catch (error) {
    outcome = { ok: false, error };
  }

  // Stop and await only this probe's own children before removing their files.
  const openSession = session as CuaDriverDisposableMcpSession | null;
  const stops = await Promise.allSettled([
    ...(openSession ? [openSession.stopAndWait(ACTIVATION_CLEANUP_TIMEOUT_MS)] : []),
    stopTrackedCuaDriverProcessAndWait(child, ACTIVATION_CLEANUP_TIMEOUT_MS),
  ]);
  const unconfirmed = stops.find((stop) => stop.status === "rejected");
  // A child that may still run keeps its private files; never remove them under it.
  if (!unconfirmed) FS.rmSync(cleanupDirectory, { recursive: true, force: true });
  if (!outcome.ok) throw outcome.error;
  if (unconfirmed) {
    throw new Error("Could not confirm Computer Use validation daemon shutdown.", {
      cause: unconfirmed.reason,
    });
  }
  return outcome.value;
}
