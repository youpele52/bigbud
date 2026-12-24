import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";

import { vi } from "vitest";
import { CUA_DRIVER_REQUIRED_TOOLS } from "@bigbud/shared/cua-driver/policy";

/** A fake `cua-driver mcp` proxy answering NDJSON JSON-RPC, for MCP client tests. */
export const HOST_ENV = { BIGBUD_CUA_HOST_BUNDLE_ID: "ai.bigbud.desktop.dev" };

export interface FakeDriver {
  readonly protocolVersion?: string;
  readonly toolDefinitions?: unknown[];
  readonly tools?: ReadonlyArray<string>;
  readonly callResult?: unknown;
}

export function makeMcpChild(failOnMethod?: string, autoExit = true, driver: FakeDriver = {}) {
  const child = new EventEmitter() as EventEmitter & {
    stdin: PassThrough;
    stdout: PassThrough;
    stderr: PassThrough;
    exitCode: number | null;
    signalCode: NodeJS.Signals | null;
    pid: number;
    kill: ReturnType<typeof vi.fn>;
  };
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.exitCode = null;
  child.signalCode = null;
  child.pid = 91;
  child.kill = vi.fn((signal: NodeJS.Signals) => {
    if (autoExit) {
      queueMicrotask(() => {
        child.exitCode = 0;
        child.signalCode = signal;
        child.emit("exit", 0, signal);
        child.emit("close", 0, signal);
      });
    }
    return true;
  });
  let buffer = "";
  child.stdin.on("data", (chunk) => {
    buffer += chunk.toString();
    for (;;) {
      const lineEnd = buffer.indexOf("\n");
      if (lineEnd === -1) break;
      const line = buffer.slice(0, lineEnd).trim();
      buffer = buffer.slice(lineEnd + 1);
      if (!line) continue;
      const request = JSON.parse(line) as { id?: number; method: string };
      if (request.id === undefined) continue;
      if (request.method === failOnMethod) {
        queueMicrotask(() => child.emit("error", new Error(`failed ${request.method}`)));
        continue;
      }
      const result =
        request.method === "tools/list"
          ? {
              tools:
                driver.toolDefinitions ??
                (driver.tools ?? CUA_DRIVER_REQUIRED_TOOLS).map((name) => ({ name })),
            }
          : request.method === "tools/call"
            ? (driver.callResult ?? { structuredContent: { overall: "ready" } })
            : { protocolVersion: driver.protocolVersion ?? "2025-06-18" };
      child.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: request.id, result })}\n`);
    }
  });
  return child;
}
