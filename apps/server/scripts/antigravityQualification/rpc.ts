/**
 * Minimal newline-delimited JSON-RPC 2.0 client for `agy acp` over stdio.
 *
 * Deliberately independent of the server packages so the qualification can be
 * re-run against any new CLI version with nothing but bun.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";

export interface RpcError {
  readonly code: number;
  readonly message: string;
  readonly data?: unknown;
}

export type RpcResult =
  | { readonly ok: true; readonly result: unknown; readonly ms: number }
  | { readonly ok: false; readonly error: RpcError; readonly ms: number }
  | { readonly ok: false; readonly timeout: true; readonly ms: number };

export interface InboundMessage {
  readonly at: number;
  readonly method: string;
  readonly id?: number | string;
  readonly params: unknown;
}

/** Reply to an agent-to-client request. Return `undefined` to leave it pending. */
export type InboundRequestHandler = (
  message: InboundMessage,
  client: AcpClient,
) => { result?: unknown; error?: RpcError } | undefined;

export interface SpawnOptions {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd: string;
  readonly env: Record<string, string>;
  readonly label: string;
}

export class AcpClient {
  readonly child: ChildProcessWithoutNullStreams;
  readonly startedAt = performance.now();
  readonly inbound: InboundMessage[] = [];
  readonly stderrTail: string[] = [];
  exitCode: number | null = null;
  exitSignal: string | null = null;
  onRequest: InboundRequestHandler = () => undefined;
  private nextId = 1;
  private buffer = "";
  private readonly pending = new Map<
    number,
    { resolve: (r: RpcResult) => void; started: number; timer: ReturnType<typeof setTimeout> }
  >();
  private readonly exitPromise: Promise<void>;

  constructor(readonly options: SpawnOptions) {
    this.child = spawn(options.command, [...options.args], {
      cwd: options.cwd,
      env: options.env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child.stdout.setEncoding("utf8");
    this.child.stdout.on("data", (chunk: string) => this.onData(chunk));
    this.child.stderr.setEncoding("utf8");
    this.child.stderr.on("data", (chunk: string) => {
      this.stderrTail.push(chunk);
      if (this.stderrTail.length > 40) this.stderrTail.shift();
    });
    this.exitPromise = new Promise((resolve) => {
      this.child.on("exit", (code, signal) => {
        this.exitCode = code;
        this.exitSignal = signal;
        for (const [id, entry] of this.pending) {
          clearTimeout(entry.timer);
          entry.resolve({
            ok: false,
            error: { code: -1, message: `process exited (${code ?? signal})` },
            ms: performance.now() - entry.started,
          });
          this.pending.delete(id);
        }
        resolve();
      });
      this.child.on("error", () => resolve());
    });
  }

  get pid(): number | undefined {
    return this.child.pid;
  }

  elapsed(): number {
    return Math.round(performance.now() - this.startedAt);
  }

  request(method: string, params: unknown, timeoutMs = 30_000): Promise<RpcResult> {
    const id = this.nextId++;
    const started = performance.now();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve({ ok: false, timeout: true, ms: Math.round(performance.now() - started) });
      }, timeoutMs);
      this.pending.set(id, { resolve, started, timer });
      this.write({ jsonrpc: "2.0", id, method, params });
    });
  }

  notify(method: string, params: unknown): void {
    this.write({ jsonrpc: "2.0", method, params });
  }

  respond(id: number | string, payload: { result?: unknown; error?: RpcError }): void {
    this.write({ jsonrpc: "2.0", id, ...payload });
  }

  updates(sessionId?: string): InboundMessage[] {
    return this.inbound.filter(
      (m) =>
        m.method === "session/update" &&
        (sessionId === undefined || (m.params as { sessionId?: string }).sessionId === sessionId),
    );
  }

  async kill(signal: NodeJS.Signals = "SIGTERM", graceMs = 3_000): Promise<void> {
    if (this.exitCode !== null || this.exitSignal !== null) return;
    this.child.kill(signal);
    const timer = setTimeout(() => this.child.kill("SIGKILL"), graceMs);
    await this.exitPromise;
    clearTimeout(timer);
  }

  waitExit(timeoutMs: number): Promise<boolean> {
    return Promise.race([
      this.exitPromise.then(() => true),
      new Promise<boolean>((r) => setTimeout(() => r(false), timeoutMs)),
    ]);
  }

  private write(message: unknown): void {
    if (this.child.stdin.writable) this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let newline = this.buffer.indexOf("\n");
    while (newline >= 0) {
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (line.length > 0) this.onLine(line);
      newline = this.buffer.indexOf("\n");
    }
  }

  private onLine(line: string): void {
    let message: Record<string, unknown>;
    try {
      message = JSON.parse(line) as Record<string, unknown>;
    } catch {
      this.stderrTail.push(`[non-json stdout] ${line.slice(0, 200)}`);
      return;
    }
    if (typeof message.method === "string") {
      const inbound: InboundMessage = {
        at: this.elapsed(),
        method: message.method,
        params: message.params,
        ...(message.id !== undefined ? { id: message.id as number | string } : {}),
      };
      this.inbound.push(inbound);
      if (inbound.id !== undefined) {
        const reply = this.onRequest(inbound, this);
        if (reply) this.respond(inbound.id, reply);
      }
      return;
    }
    const id = message.id as number;
    const entry = this.pending.get(id);
    if (!entry) return;
    this.pending.delete(id);
    clearTimeout(entry.timer);
    const ms = Math.round(performance.now() - entry.started);
    entry.resolve(
      message.error
        ? { ok: false, error: message.error as RpcError, ms }
        : { ok: true, result: message.result, ms },
    );
  }
}
