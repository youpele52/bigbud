import type { ContractRpcResponse } from "./verify-cua-driver-contract.outcomes.ts";

/** Same bound as the desktop client (`cuaDriver.mcpClient.ts`). */
export const CONTRACT_MAX_BUFFERED_BYTES = 25 * 1024 * 1024;
export const CONTRACT_REQUEST_TIMEOUT_MS = 30_000;

export interface ContractRpcTransport {
  readonly stdin: NodeJS.WritableStream;
  readonly stdout: NodeJS.ReadableStream;
  once(event: "exit", listener: (code: number | null, signal: string | null) => void): unknown;
}

interface PendingRequest {
  readonly method: string;
  readonly resolve: (response: ContractRpcResponse) => void;
  readonly reject: (error: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

/**
 * Strict NDJSON JSON-RPC client for the contract harness. Any framing or
 * correlation fault (non-JSON line, oversize buffer, duplicate or unknown
 * response id, partial frame at end of stream) fails the whole client: the
 * harness never guesses which request a stray frame belonged to.
 */
export class ContractRpcClient {
  private buffer = Buffer.alloc(0);
  private nextId = 1;
  private failure: Error | null = null;
  private readonly pending = new Map<number, PendingRequest>();
  private readonly settled = new Set<number>();

  constructor(
    private readonly transport: ContractRpcTransport,
    private readonly options: { readonly maxBufferedBytes?: number } = {},
  ) {
    transport.stdout.on("data", (chunk: Buffer | string) => this.onData(chunk));
    transport.stdout.on("end", () => this.onEnd());
    transport.stdout.on("error", (error: Error) => this.fail(error));
    transport.stdin.on("error", (error: Error) => this.fail(error));
    transport.once("exit", (code, signal) => {
      this.rejectAll(new Error(`MCP proxy exited (code=${code}, signal=${signal}).`));
    });
  }

  /** The first fatal protocol error, if any. */
  get protocolFailure(): Error | null {
    return this.failure;
  }

  notify(method: string): void {
    this.assertUsable();
    this.transport.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method })}\n`);
  }

  /** Resolves with the raw `result`/`error` member; rejects on timeout or protocol failure. */
  request(
    method: string,
    params?: Record<string, unknown>,
    timeoutMs = CONTRACT_REQUEST_TIMEOUT_MS,
  ): Promise<ContractRpcResponse> {
    this.assertUsable();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.settled.add(id);
        reject(new Error(`MCP request '${method}' (id ${id}) timed out after ${timeoutMs} ms.`));
      }, timeoutMs);
      this.pending.set(id, { method, resolve, reject, timer });
      this.transport.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) })}\n`,
      );
    });
  }

  private assertUsable(): void {
    if (this.failure) throw this.failure;
  }

  private onData(chunk: Buffer | string): void {
    if (this.failure) return;
    this.buffer = Buffer.concat([
      this.buffer,
      typeof chunk === "string" ? Buffer.from(chunk) : chunk,
    ]);
    for (;;) {
      const lineEnd = this.buffer.indexOf("\n");
      if (lineEnd < 0) break;
      const line = this.buffer.subarray(0, lineEnd).toString("utf8").trim();
      this.buffer = this.buffer.subarray(lineEnd + 1);
      if (line) this.onLine(line);
      if (this.failure) return;
    }
    const limit = this.options.maxBufferedBytes ?? CONTRACT_MAX_BUFFERED_BYTES;
    if (this.buffer.length > limit) {
      this.fail(new Error(`MCP output exceeded ${limit} buffered bytes without a frame end.`));
    }
  }

  private onLine(line: string): void {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      this.fail(new Error(`MCP proxy wrote a non-JSON line: ${line.slice(0, 200)}`));
      return;
    }
    if (!message || typeof message !== "object" || Array.isArray(message)) {
      this.fail(new Error(`MCP proxy wrote a non-object frame: ${line.slice(0, 200)}`));
      return;
    }
    const record = message as Record<string, unknown>;
    // Server notifications carry a method and no id; they answer nothing.
    if (record.id === undefined && typeof record.method === "string") return;
    const id = record.id;
    if (typeof id !== "number") {
      this.fail(new Error(`MCP frame has no usable id: ${line.slice(0, 200)}`));
      return;
    }
    const request = this.pending.get(id);
    if (!request) {
      this.fail(
        new Error(
          this.settled.has(id)
            ? `MCP proxy sent a duplicate or late response for id ${id}.`
            : `MCP proxy sent a response for unknown id ${id}.`,
        ),
      );
      return;
    }
    const hasError = Object.hasOwn(record, "error");
    if (hasError === Object.hasOwn(record, "result")) {
      this.fail(new Error(`MCP response ${id} must carry exactly one of result or error.`));
      return;
    }
    this.pending.delete(id);
    this.settled.add(id);
    clearTimeout(request.timer);
    request.resolve(hasError ? { error: record.error } : { result: record.result });
  }

  private onEnd(): void {
    if (this.buffer.toString("utf8").trim().length > 0) {
      this.fail(new Error("MCP proxy output ended with a partial frame."));
      return;
    }
    this.rejectAll(new Error("MCP proxy output ended."));
  }

  private fail(error: Error): void {
    if (!this.failure) this.failure = error;
    this.rejectAll(this.failure);
  }

  private rejectAll(error: Error): void {
    for (const request of this.pending.values()) {
      clearTimeout(request.timer);
      request.reject(error);
    }
    for (const id of this.pending.keys()) this.settled.add(id);
    this.pending.clear();
  }
}
