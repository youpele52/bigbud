import type * as ChildProcess from "node:child_process";
import { cuaDriverRuntimeProfileFromEnvironment } from "@bigbud/shared/cua-driver/runtimeProfile";
import {
  validateCuaDriverMcpProtocol,
  validateCuaDriverMcpTools,
} from "@bigbud/shared/cua-driver/mcpCompatibility";

import {
  assertCuaDriverMcpStartAllowed,
  stopCuaDriverMcpProcess,
  stopCuaDriverMcpProcessAndWait,
  stopCuaDriverMcpProcesses,
  stopCuaDriverMcpProcessesAndWait,
} from "./cuaDriver.mcpProcess";
import {
  CUA_DRIVER_REQUEST_TIMEOUT_MS,
  JSONRPC_VERSION,
  MCP_PROTOCOL_VERSION,
  createMcpChild,
  parseToolNames,
  requestResponse,
  unwrapToolResult,
  writeMessage,
} from "./cuaDriver.mcpClient.transport";

interface CuaDriverMcpOptions {
  readonly socketPath?: string;
  readonly environment?: NodeJS.ProcessEnv;
  readonly timeoutMs?: number;
  /**
   * Call `toolName` even when `tools/list` does not advertise it. All required
   * tools must still be listed. Only the activation policy probe uses this:
   * Driver 0.38 hides policy-denied tools (`kill_app`) from `tools/list`, while
   * 0.9.1 listed them; both deny the call itself.
   */
  readonly allowUnadvertisedTool?: boolean;
}

interface PersistentMcpSession {
  readonly strictCompatibility: boolean;
  /** With strict checks, also reject tools outside `requiredTools`. */
  readonly exclusiveInventory: boolean;
  /** The selected release profile's allowlist (policy v1 for unverified runtimes). */
  readonly requiredTools: ReadonlyArray<string>;
  readonly key: string;
  readonly child: ChildProcess.ChildProcessWithoutNullStreams;
  availableTools: ReadonlySet<string> | null;
  nextRequestId: number;
  queue: Promise<void>;
}

let persistentSession: PersistentMcpSession | null = null;

function stopSession(session: PersistentMcpSession): void {
  stopCuaDriverMcpProcess(session.child);
}

export function stopCuaDriverMcpClient(): void {
  persistentSession = null;
  stopCuaDriverMcpProcesses();
}

export function stopCuaDriverMcpClientAndWait(timeoutMs = 5_000): Promise<void> {
  persistentSession = null;
  return stopCuaDriverMcpProcessesAndWait(timeoutMs);
}

function getPersistentSession(
  binaryPath: string,
  socketPath: string,
  environment: NodeJS.ProcessEnv,
): PersistentMcpSession {
  // Profile and generation are part of the key: a replaced runtime never reuses a proxy.
  const profile = cuaDriverRuntimeProfileFromEnvironment(environment);
  const key = [
    binaryPath,
    socketPath,
    profile.release?.version ?? "unverified",
    environment.BIGBUD_CUA_RUNTIME_GENERATION ?? "",
  ].join("\0");
  if (
    persistentSession?.key === key &&
    persistentSession.child.exitCode === null &&
    persistentSession.child.signalCode === null
  ) {
    return persistentSession;
  }
  if (persistentSession) stopSession(persistentSession);
  persistentSession = {
    strictCompatibility: profile.strictMcp,
    exclusiveInventory: profile.exclusiveMcp,
    requiredTools: profile.policy.requiredTools,
    key,
    child: createMcpChild(binaryPath, socketPath, environment),
    availableTools: null,
    nextRequestId: 1,
    queue: Promise.resolve(),
  };
  return persistentSession;
}

async function initializeSession(
  session: PersistentMcpSession,
  timeoutMs: number | undefined,
): Promise<ReadonlySet<string>> {
  if (session.availableTools) return session.availableTools;
  const initializeId = session.nextRequestId++;
  const deadline = Date.now() + (timeoutMs ?? CUA_DRIVER_REQUEST_TIMEOUT_MS);
  const initialized = await requestResponse(
    session.child,
    initializeId,
    "initialize",
    {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "bigbud-desktop", version: "1.0.0" },
    },
    timeoutMs,
  );
  if (session.strictCompatibility) validateCuaDriverMcpProtocol(initialized);
  await writeMessage(session.child, {
    jsonrpc: JSONRPC_VERSION,
    method: "notifications/initialized",
  });
  const toolsId = session.nextRequestId++;
  const tools = await requestResponse(
    session.child,
    toolsId,
    "tools/list",
    undefined,
    Math.max(1, deadline - Date.now()),
  );
  if (session.strictCompatibility) {
    validateCuaDriverMcpTools(tools, {
      requiredTools: session.requiredTools,
      exclusive: session.exclusiveInventory,
    });
  }
  session.availableTools = parseToolNames(tools);
  return session.availableTools;
}

function validateAvailableTool(
  availableTools: ReadonlySet<string>,
  toolName: string,
  allowUnadvertisedTool: boolean | undefined,
  requiredTools: ReadonlyArray<string>,
): void {
  const missingTools = requiredTools.filter((name) => !availableTools.has(name));
  if (missingTools.length > 0) {
    throw new Error(`cua-driver is missing required tools: ${missingTools.join(", ")}.`);
  }
  if (!allowUnadvertisedTool && !availableTools.has(toolName)) {
    throw new Error(`cua-driver did not advertise tool '${toolName}'.`);
  }
}

async function callPersistentSessionTool(
  session: PersistentMcpSession,
  toolName: string,
  args: Record<string, unknown>,
  timeoutMs: number | undefined,
  allowUnadvertisedTool: boolean | undefined,
): Promise<unknown> {
  const previous = session.queue;
  let release!: () => void;
  session.queue = new Promise<void>((resolve) => {
    release = resolve;
  });
  await previous;
  const deadline = Date.now() + (timeoutMs ?? CUA_DRIVER_REQUEST_TIMEOUT_MS);
  try {
    validateAvailableTool(
      await initializeSession(session, timeoutMs),
      toolName,
      allowUnadvertisedTool,
      session.requiredTools,
    );
    const requestId = session.nextRequestId++;
    return unwrapToolResult(
      await requestResponse(
        session.child,
        requestId,
        "tools/call",
        { name: toolName, arguments: args },
        Math.max(1, deadline - Date.now()),
      ),
    );
  } catch (error) {
    if (persistentSession === session) persistentSession = null;
    stopSession(session);
    throw error;
  } finally {
    release();
  }
}

export async function callCuaDriverTool(
  binaryPath: string,
  toolName: string,
  args: Record<string, unknown>,
  options: CuaDriverMcpOptions = {},
): Promise<unknown> {
  assertCuaDriverMcpStartAllowed();
  const socketPath =
    options.socketPath ??
    options.environment?.BIGBUD_CUA_ENDPOINT?.trim() ??
    options.environment?.BIGBUD_CUA_DRIVER_SOCKET?.trim() ??
    process.env.BIGBUD_CUA_ENDPOINT?.trim() ??
    process.env.BIGBUD_CUA_DRIVER_SOCKET?.trim();
  const environment = options.environment ?? process.env;
  if (socketPath) {
    return callPersistentSessionTool(
      getPersistentSession(binaryPath, socketPath, environment),
      toolName,
      args,
      options.timeoutMs,
      options.allowUnadvertisedTool,
    );
  }
  const child = createMcpChild(binaryPath, undefined, environment);

  try {
    await requestResponse(child, 1, "initialize", {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "bigbud-desktop", version: "1.0.0" },
    });
    await writeMessage(child, {
      jsonrpc: JSONRPC_VERSION,
      method: "notifications/initialized",
    });
    const availableTools = parseToolNames(await requestResponse(child, 2, "tools/list"));
    validateAvailableTool(
      availableTools,
      toolName,
      options.allowUnadvertisedTool,
      cuaDriverRuntimeProfileFromEnvironment(environment).policy.requiredTools,
    );
    const result = await requestResponse(child, 3, "tools/call", {
      name: toolName,
      arguments: args,
    });
    return unwrapToolResult(result);
  } finally {
    stopCuaDriverMcpProcess(child);
  }
}

/**
 * A client owned by one caller and never stored as the shared desktop session,
 * so opening it cannot evict the live proxy (managed activation probes a
 * throwaway endpoint with it). The caller must `stopAndWait` on every exit.
 */
export interface CuaDriverDisposableMcpSession {
  readonly call: (
    toolName: string,
    args: Record<string, unknown>,
    options: { readonly timeoutMs: number; readonly allowUnadvertisedTool?: boolean },
  ) => Promise<unknown>;
  readonly stopAndWait: (timeoutMs: number) => Promise<void>;
}

export function openDisposableCuaDriverMcpSession(
  binaryPath: string,
  socketPath: string,
  environment: NodeJS.ProcessEnv,
  /** The staged release's profile; strict validates protocol and schemas even for known releases. */
  expectation: {
    readonly requiredTools: ReadonlyArray<string>;
    readonly strict: boolean;
    readonly exclusive?: boolean;
  } = {
    requiredTools: cuaDriverRuntimeProfileFromEnvironment(environment).policy.requiredTools,
    strict: cuaDriverRuntimeProfileFromEnvironment(environment).strictMcp,
  },
): CuaDriverDisposableMcpSession {
  assertCuaDriverMcpStartAllowed();
  const session: PersistentMcpSession = {
    strictCompatibility: expectation.strict,
    exclusiveInventory: expectation.exclusive ?? false,
    requiredTools: expectation.requiredTools,
    key: `disposable\0${binaryPath}\0${socketPath}`,
    child: createMcpChild(binaryPath, socketPath, environment),
    availableTools: null,
    nextRequestId: 1,
    queue: Promise.resolve(),
  };
  return {
    call: (toolName, args, options) =>
      callPersistentSessionTool(
        session,
        toolName,
        args,
        options.timeoutMs,
        options.allowUnadvertisedTool,
      ),
    stopAndWait: (timeoutMs) => stopCuaDriverMcpProcessAndWait(session.child, timeoutMs),
  };
}
