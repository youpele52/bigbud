import * as ChildProcess from "node:child_process";
import { makeCuaDriverChildEnvironment } from "@bigbud/shared/cua-driver/childEnvironment";
import {
  cuaDriverEmbeddedEnvironment,
  cuaDriverMcpArguments,
} from "@bigbud/shared/cua-driver/invocation";

import { trackCuaDriverMcpChild } from "./cuaDriver.mcpProcess";

/** NDJSON JSON-RPC framing and child creation shared by every cua-driver MCP client. */
export const JSONRPC_VERSION = "2.0";
export const MCP_PROTOCOL_VERSION = "2025-06-18";
export const CUA_DRIVER_REQUEST_TIMEOUT_MS = 15 * 60_000;
const CUA_DRIVER_MAX_MESSAGE_BYTES = 25 * 1024 * 1024;

export function parseToolNames(result: unknown): ReadonlySet<string> {
  if (!result || typeof result !== "object") return new Set();
  const tools = (result as Record<string, unknown>).tools;
  if (!Array.isArray(tools)) return new Set();
  return new Set(
    tools.flatMap((tool) =>
      tool && typeof tool === "object" && typeof tool.name === "string" ? [tool.name] : [],
    ),
  );
}

export function writeMessage(
  child: ChildProcess.ChildProcessWithoutNullStreams,
  message: unknown,
): Promise<void> {
  const body = JSON.stringify(message);
  return new Promise((resolve, reject) => {
    child.stdin.write(`${body}\n`, (error) => {
      if (error) {
        reject(error);
        return;
      }
      resolve();
    });
  });
}

export async function requestResponse(
  child: ChildProcess.ChildProcessWithoutNullStreams,
  id: number,
  method: string,
  params?: Record<string, unknown>,
  timeoutMs = CUA_DRIVER_REQUEST_TIMEOUT_MS,
): Promise<unknown> {
  return await new Promise((resolve, reject) => {
    let buffer = Buffer.alloc(0);
    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error(`cua-driver MCP request '${method}' timed out.`));
    }, timeoutMs);

    const cleanup = () => {
      clearTimeout(timeout);
      child.stdout.removeListener("data", onData);
      child.removeListener("error", onError);
      child.removeListener("exit", onClosed);
    };

    const onError = (error: Error) => {
      cleanup();
      reject(error);
    };

    const onClosed = (...details: ReadonlyArray<unknown>) => {
      cleanup();
      reject(new Error(`cua-driver MCP transport closed (${details.join(", ") || "no details"}).`));
    };

    const onData = (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length > CUA_DRIVER_MAX_MESSAGE_BYTES) {
        cleanup();
        reject(new Error("cua-driver MCP response exceeded the maximum size."));
        return;
      }
      for (;;) {
        const lineEnd = buffer.indexOf("\n");
        if (lineEnd === -1) {
          return;
        }
        const body = buffer.slice(0, lineEnd).toString("utf8").trim();
        buffer = buffer.slice(lineEnd + 1);
        if (!body) continue;
        let message: Record<string, unknown>;
        try {
          message = JSON.parse(body) as Record<string, unknown>;
        } catch (error) {
          cleanup();
          reject(error);
          return;
        }
        if (message.id !== id) {
          continue;
        }
        cleanup();
        if (message.error && typeof message.error === "object") {
          const errorRecord = message.error as Record<string, unknown>;
          reject(
            new Error(
              typeof errorRecord.message === "string"
                ? errorRecord.message
                : "cua-driver returned an MCP error.",
            ),
          );
          return;
        }
        resolve(message.result);
        return;
      }
    };

    child.stdout.on("data", onData);
    child.once("error", onError);
    child.once("exit", onClosed);
    void writeMessage(child, {
      jsonrpc: JSONRPC_VERSION,
      id,
      method,
      ...(params ? { params } : {}),
    }).catch(onError);
  });
}

function readEmbeddedHostBundleId(environment: NodeJS.ProcessEnv): string {
  const hostBundleId =
    environment.BIGBUD_CUA_HOST_BUNDLE_ID?.trim() ?? environment.CUA_DRIVER_HOST_BUNDLE_ID?.trim();
  if (!hostBundleId) {
    throw new Error("Embedded cua-driver MCP requires the Electron host bundle ID.");
  }
  return hostBundleId;
}

export function createMcpChild(
  binaryPath: string,
  socketPath: string | undefined,
  environment: NodeJS.ProcessEnv,
): ChildProcess.ChildProcessWithoutNullStreams {
  const hostBundleId = socketPath ? readEmbeddedHostBundleId(environment) : undefined;
  const child = trackCuaDriverMcpChild(
    ChildProcess.spawn(
      binaryPath,
      socketPath ? [...cuaDriverMcpArguments(socketPath, hostBundleId!)] : ["mcp"],
      {
        env: makeCuaDriverChildEnvironment(
          environment,
          socketPath ? cuaDriverEmbeddedEnvironment(socketPath, hostBundleId!) : {},
        ),
        stdio: ["pipe", "pipe", "pipe"],
        shell: false,
      },
    ),
  );
  child.stderr.on("data", () => {});
  return child;
}

export function unwrapToolResult(result: unknown): unknown {
  if (
    !result ||
    typeof result !== "object" ||
    (result as Record<string, unknown>).isError !== true
  ) {
    return result;
  }
  const content = (result as Record<string, unknown>).content;
  const message = Array.isArray(content)
    ? content.find((entry): entry is { text: string } =>
        Boolean(entry && typeof entry === "object" && typeof entry.text === "string"),
      )?.text
    : undefined;
  throw new Error(message ?? "cua-driver reported an MCP tool error.");
}
