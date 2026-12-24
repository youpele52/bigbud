import { EventEmitter } from "node:events";
import * as FS from "node:fs";
import { PassThrough } from "node:stream";

/** Static input schemas per release, so synthetic tool lists pass real schema validation. */
function liveSchemas(version: "0.38.0" | "0.76.3"): Record<string, { inputSchema: unknown }> {
  return (
    JSON.parse(
      FS.readFileSync(
        new URL(`./fixtures/cua-driver/${version}/live-schema.darwin.json`, import.meta.url),
        "utf8",
      ),
    ) as { tools: Record<string, { inputSchema: unknown }> }
  ).tools;
}

/**
 * A `ChildProcess`-shaped fake: PassThrough stdio, recorded signals and a
 * manual `exit`. No process is ever spawned.
 */
export class FakeContractChild extends EventEmitter {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly signals: Array<NodeJS.Signals | undefined> = [];
  pid: number | undefined = 4_242;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;

  /** Called for each signal; by default a child honours SIGTERM on the next tick. */
  onSignal: (signal: NodeJS.Signals | undefined) => void = (signal) => {
    setImmediate(() => this.exit(null, signal ?? "SIGTERM"));
  };

  kill(signal?: NodeJS.Signals): boolean {
    this.signals.push(signal);
    this.onSignal(signal);
    return true;
  }

  exit(code: number | null, signal: NodeJS.Signals | null): void {
    if (this.exitCode !== null || this.signalCode !== null) return;
    this.exitCode = code;
    this.signalCode = signal;
    this.emit("exit", code, signal);
  }
}

export interface RecordedRequest {
  readonly id?: number;
  readonly method: string;
  readonly params?: Record<string, unknown>;
}

/**
 * Wire a fake MCP proxy: every line written to stdin is parsed and passed to
 * `respond`, whose return value (a raw line, an object frame or nothing) is
 * written to stdout.
 */
export function fakeMcpProxy(
  respond: (request: RecordedRequest) => string | Record<string, unknown> | undefined,
): { readonly child: FakeContractChild; readonly requests: Array<RecordedRequest> } {
  const child = new FakeContractChild();
  const requests: Array<RecordedRequest> = [];
  let pending = "";
  child.stdin.on("data", (chunk: Buffer) => {
    pending += chunk.toString("utf8");
    for (;;) {
      const end = pending.indexOf("\n");
      if (end < 0) return;
      const request = JSON.parse(pending.slice(0, end)) as RecordedRequest;
      pending = pending.slice(end + 1);
      requests.push(request);
      const reply = respond(request);
      if (reply === undefined) continue;
      child.stdout.write(typeof reply === "string" ? reply : `${JSON.stringify(reply)}\n`);
    }
  });
  return { child, requests };
}

export const toolResult = (text: string, isError = false) => ({
  content: [{ type: "text", text }],
  ...(isError ? { isError: true } : {}),
});

export const EXACT_DENIAL = "Permission denied: tool 'kill_app' is explicitly denied";

/** A well-behaved Driver; `overrides` replaces the frame for one tool or method. */
export function contractDriverResponder(
  requiredTools: ReadonlyArray<string>,
  overrides: Readonly<Record<string, Record<string, unknown> | undefined>> = {},
  schemaVersion: "0.38.0" | "0.76.3" = "0.38.0",
) {
  const schemas = liveSchemas(schemaVersion);
  return (request: RecordedRequest): Record<string, unknown> | undefined => {
    if (request.id === undefined) return undefined;
    const tool = request.method === "tools/call" ? String(request.params?.name) : request.method;
    const override = overrides[tool];
    if (override) return { jsonrpc: "2.0", id: request.id, ...override };
    const result: unknown =
      request.method === "initialize"
        ? { protocolVersion: "2025-06-18", capabilities: {} }
        : request.method === "tools/list"
          ? {
              tools: requiredTools.map((name) => ({
                name,
                inputSchema: schemas[name]?.inputSchema,
              })),
            }
          : tool === "kill_app"
            ? toolResult(EXACT_DENIAL, true)
            : toolResult(`${tool} ok`);
    return { jsonrpc: "2.0", id: request.id, result };
  };
}
