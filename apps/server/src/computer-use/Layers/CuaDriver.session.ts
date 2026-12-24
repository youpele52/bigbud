import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";

import { makeCuaDriverChildEnvironment } from "@bigbud/shared/cua-driver/childEnvironment";
import {
  cuaDriverEmbeddedEnvironment,
  cuaDriverMcpArguments,
} from "@bigbud/shared/cua-driver/invocation";
import {
  assertCuaDriverLaunchEnvironment,
  cuaDriverRuntimeProfileFromEnvironment,
  type CuaDriverRuntimeProfile,
} from "@bigbud/shared/cua-driver/runtimeProfile";
import {
  validateCuaDriverMcpProtocol,
  validateCuaDriverMcpTools,
} from "@bigbud/shared/cua-driver/mcpCompatibility";

import { parseAvailableTools } from "./CuaDriver.results.ts";
import { requestResponse, stderrTails, writeMessage } from "./CuaDriver.framing.ts";
import type { CuaDriverCallQueue } from "./CuaDriver.queue.ts";
import { COMPUTER_USE_STOPPED_BY_USER_MESSAGE } from "../computerUseAdmission.ts";
import {
  requireCuaDriverEmbeddedHostBundleId,
  type CuaDriverSession,
} from "./CuaDriver.runtime.ts";

const JSONRPC_VERSION = "2.0";
const MCP_PROTOCOL_VERSION = "2025-06-18";
const CUA_DRIVER_STDERR_TAIL_BYTES = 4 * 1024;

export function resolveCuaDriverCommand(): string {
  return process.env.BIGBUD_CUA_DRIVER_PATH?.trim() || "cua-driver";
}

export function stopChild(child: ChildProcessWithoutNullStreams): void {
  if (child.exitCode !== null || child.signalCode !== null) {
    return;
  }
  child.removeAllListeners();
  child.stdin.removeAllListeners();
  child.stdout.removeAllListeners();
  child.stderr.removeAllListeners();
  child.kill("SIGTERM");
}

/** The endpoint the desktop launched this backend with. */
export function launchCuaDriverSocketPath(): string | undefined {
  return process.env.BIGBUD_CUA_ENDPOINT?.trim() ?? process.env.BIGBUD_CUA_DRIVER_SOCKET?.trim();
}

/**
 * The profile the desktop selected from verified runtime identity. An unrecognised value, or a
 * desktop-managed launch without a verified daemon, leaves computer use unavailable (no tools
 * allowed, every call fails before any spawn) rather than guessing or using PATH.
 */
export function readRuntimeProfile():
  | { readonly profile: CuaDriverRuntimeProfile; readonly error: null }
  | { readonly profile: null; readonly error: string } {
  try {
    assertCuaDriverLaunchEnvironment(process.env);
    return { profile: cuaDriverRuntimeProfileFromEnvironment(process.env), error: null };
  } catch (error) {
    return { profile: null, error: error instanceof Error ? error.message : String(error) };
  }
}

/** Spawns one proxy at `socketPath` (or bare stdio `mcp`) and checks protocol and inventory. */
export async function createSession(
  profile: CuaDriverRuntimeProfile,
  socketPath: string | undefined,
): Promise<CuaDriverSession> {
  const hostBundleId = socketPath ? requireCuaDriverEmbeddedHostBundleId(process.env) : undefined;
  const child = spawn(
    resolveCuaDriverCommand(),
    socketPath ? [...cuaDriverMcpArguments(socketPath, hostBundleId!)] : ["mcp"],
    {
      env: makeCuaDriverChildEnvironment(
        process.env,
        socketPath ? cuaDriverEmbeddedEnvironment(socketPath, hostBundleId!) : {},
      ),
      stdio: ["pipe", "pipe", "pipe"],
      shell: false,
    },
  );
  stderrTails.set(child, "");
  child.stderr.on("data", (chunk: Buffer | string) => {
    stderrTails.set(
      child,
      `${stderrTails.get(child) ?? ""}${chunk.toString()}`.slice(-CUA_DRIVER_STDERR_TAIL_BYTES),
    );
  });
  try {
    const initialized = await requestResponse(child, 1, "initialize", {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "bigbud", version: "1.0.0" },
    });
    if (profile.strictMcp) validateCuaDriverMcpProtocol(initialized);
    await writeMessage(child, {
      jsonrpc: JSONRPC_VERSION,
      method: "notifications/initialized",
    });
    const tools = await requestResponse(child, 2, "tools/list");
    if (profile.strictMcp) {
      validateCuaDriverMcpTools(tools, {
        requiredTools: profile.policy.requiredTools,
        exclusive: profile.exclusiveMcp,
      });
    }
    const availableTools = parseAvailableTools(tools);
    const missingTools = profile.policy.requiredTools.filter((name) => !availableTools.has(name));
    if (missingTools.length > 0) {
      throw new Error(`cua-driver is missing required tools: ${missingTools.join(", ")}.`);
    }
    return { child, availableTools, nextId: 3 };
  } catch (error) {
    stopChild(child);
    throw error;
  }
}

export function isSessionAlive(session: CuaDriverSession | null): session is CuaDriverSession {
  return session !== null && session.child.exitCode === null && session.child.signalCode === null;
}

/** Settles with `pending` or rejects after `timeoutMs`; a late session is stopped, never used. */
export async function settleSessionWithin(
  pending: Promise<CuaDriverSession>,
  timeoutMs: number,
): Promise<CuaDriverSession> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      pending,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("cua-driver verification timed out.")),
          timeoutMs,
        );
      }),
    ]);
  } catch (error) {
    void pending.then(
      (created) => stopChild(created.child),
      () => undefined,
    );
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/** A session created for halted work is never used: its child is stopped once it exists. */
export async function createSessionFor(
  profile: CuaDriverRuntimeProfile,
  socketPath: string | undefined,
  calls: CuaDriverCallQueue,
  isCurrent: () => boolean,
): Promise<CuaDriverSession> {
  const pending = createSession(profile, socketPath);
  try {
    const created = await calls.abortable(pending);
    if (!isCurrent()) throw new Error(COMPUTER_USE_STOPPED_BY_USER_MESSAGE);
    return created;
  } catch (error) {
    void pending.then(
      (created) => stopChild(created.child),
      () => undefined,
    );
    throw error;
  }
}
