import { randomBytes } from "node:crypto";
import { createServer, type Server, type Socket } from "node:net";
import { isAbsolute } from "node:path";
import { chmod, link, lstat, rename, unlink } from "node:fs/promises";

export const TERMINAL_HOOK_LAUNCH_MAX_FRAME_BYTES = 4_096;
export const TERMINAL_HOOK_LAUNCH_DEADLINE_MS = 750;
export const TERMINAL_HOOK_LAUNCH_MAX_CONNECTIONS = 16;
export const TERMINAL_HOOK_LAUNCH_MAX_REGISTRATIONS = 4_096;

export const TERMINAL_HOOK_LAUNCH_PROVIDERS = [
  "claude",
  "codex",
  "copilot",
  "opencode",
  "ohMyPi",
  "pi",
] as const;
export type TerminalHookLaunchProvider = (typeof TERMINAL_HOOK_LAUNCH_PROVIDERS)[number];

export interface TerminalHookLaunchRequest {
  readonly token: string;
  /** Fixed by the native launcher subcommand; older launchers omit it and mean Claude. */
  readonly provider?: TerminalHookLaunchProvider;
  readonly executable: string;
  readonly args: readonly string[];
  readonly cwd?: string | null;
  readonly codexHome?: string | null;
}

/** What the owner needs to prepare one provider child. */
export interface TerminalHookLaunchInput {
  readonly provider: TerminalHookLaunchProvider;
  readonly executable: string;
  readonly args: readonly string[];
  readonly cwd?: string;
  readonly codexHome?: string;
}

export interface TerminalHookLaunchReply {
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
}

export interface TerminalHookLaunchRegistration {
  readonly token: string;
  readonly close: () => void;
}

export interface TerminalHookLaunchBrokerOptions {
  readonly socketPath: string;
  readonly deadlineMs?: number;
  readonly maxConnections?: number;
  readonly maxRegistrations?: number;
}

interface PreparedReply extends TerminalHookLaunchReply {
  readonly close?: () => void | Promise<void>;
}
type Launcher = (input: TerminalHookLaunchInput) => Promise<PreparedReply | undefined>;
interface Registration {
  readonly isCurrent: () => boolean;
  readonly prepare: Launcher;
}

const HOOK_ENV_KEYS = [
  "BIGBUD_TERMINAL_HOOK_CALLBACK_SOCKET",
  "BIGBUD_TERMINAL_HOOK_TOKEN",
  "BIGBUD_TERMINAL_HOOK_PANE",
  "BIGBUD_TERMINAL_HOOK_LAUNCH",
] as const;

function isHookEnvironment(value: Readonly<Record<string, string>>): boolean {
  const keys = Object.keys(value);
  return (
    keys.length === HOOK_ENV_KEYS.length &&
    HOOK_ENV_KEYS.every((key) => typeof value[key] === "string" && value[key]!.length > 0)
  );
}

const REQUEST_KEYS = new Set(["token", "provider", "executable", "args", "cwd", "codexHome"]);
const optionalPath = (value: unknown) =>
  value === undefined ||
  value === null ||
  (typeof value === "string" && value.length <= 4_096 && isAbsolute(value));

function isRequest(value: unknown): value is TerminalHookLaunchRequest {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const request = value as Record<string, unknown>;
  return (
    Object.keys(request).every((key) => REQUEST_KEYS.has(key)) &&
    (request.provider === undefined ||
      TERMINAL_HOOK_LAUNCH_PROVIDERS.includes(request.provider as TerminalHookLaunchProvider)) &&
    optionalPath(request.cwd) &&
    optionalPath(request.codexHome) &&
    typeof request.token === "string" &&
    /^[a-f0-9]{64}$/u.test(request.token) &&
    typeof request.executable === "string" &&
    isAbsolute(request.executable) &&
    Array.isArray(request.args) &&
    request.args.length <= 256 &&
    request.args.every((arg) => typeof arg === "string" && arg.length <= 4_096)
  );
}

export class TerminalHookLaunchGrants {
  private readonly registrations = new Map<string, Registration>();
  private stopped = false;

  constructor(private readonly limit = TERMINAL_HOOK_LAUNCH_MAX_REGISTRATIONS) {}

  get size() {
    return this.registrations.size;
  }

  register(isCurrent: () => boolean, prepare: Launcher): TerminalHookLaunchRegistration {
    if (this.stopped || this.registrations.size >= this.limit)
      throw new Error("Terminal launch registration limit reached or broker closed");
    const token = randomBytes(32).toString("hex");
    this.registrations.set(token, { isCurrent, prepare });
    return {
      token,
      close: () => {
        this.registrations.delete(token);
      },
    };
  }

  clear() {
    this.stopped = true;
    this.registrations.clear();
  }

  async prepare(value: unknown, alive: () => boolean): Promise<PreparedReply | undefined> {
    if (!isRequest(value)) return undefined;
    const entry = this.registrations.get(value.token);
    if (!entry?.isCurrent()) return undefined;
    const reply = await entry.prepare({
      provider: value.provider ?? "claude",
      executable: value.executable,
      args: value.args,
      ...(value.cwd ? { cwd: value.cwd } : {}),
      ...(value.codexHome ? { codexHome: value.codexHome } : {}),
    });
    if (!reply) return undefined;
    if (
      this.registrations.get(value.token) !== entry ||
      !entry.isCurrent() ||
      !alive() ||
      !Array.isArray(reply.args) ||
      reply.args.some((arg) => typeof arg !== "string") ||
      !isHookEnvironment(reply.env) ||
      Buffer.byteLength(JSON.stringify({ args: reply.args, env: reply.env })) + 1 >
        TERMINAL_HOOK_LAUNCH_MAX_FRAME_BYTES
    ) {
      await reply.close?.();
      return undefined;
    }
    return reply;
  }
}

/** Private one-request-per-connection bridge used by the native terminal launcher. */
export class TerminalHookLaunchBroker {
  private readonly grants: TerminalHookLaunchGrants;
  private activeConnections = 0;
  private stopped = false;

  private socketIdentity:
    | { readonly dev: number; readonly ino: number; readonly uid: number }
    | undefined;

  private constructor(
    private readonly server: Server,
    private readonly options: TerminalHookLaunchBrokerOptions,
  ) {
    this.grants = new TerminalHookLaunchGrants(options.maxRegistrations);
  }

  static async start(options: TerminalHookLaunchBrokerOptions): Promise<TerminalHookLaunchBroker> {
    const server = createServer({ allowHalfOpen: true, pauseOnConnect: true });
    const broker = new TerminalHookLaunchBroker(server, options);
    server.on("connection", (socket) => broker.handle(socket));
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => reject(error);
      server.once("error", onError);
      server.listen(options.socketPath, () => {
        server.removeListener("error", onError);
        resolve();
      });
    });
    try {
      await chmod(options.socketPath, 0o600);
      const socket = await lstat(options.socketPath);
      if (!socket.isSocket()) throw new Error("Terminal launch endpoint is not a Unix socket");
      broker.socketIdentity = { dev: socket.dev, ino: socket.ino, uid: socket.uid };
      return broker;
    } catch (error) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      throw error;
    }
  }

  register(isCurrent: () => boolean, prepare: Launcher): TerminalHookLaunchRegistration {
    return this.grants.register(isCurrent, prepare);
  }

  async close(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    this.grants.clear();
    const socket = await lstat(this.options.socketPath).catch(() => undefined);
    const identity = this.socketIdentity;
    const isOwnedSocket = Boolean(
      identity &&
      socket?.isSocket() &&
      socket.dev === identity.dev &&
      socket.ino === identity.ino &&
      socket.uid === identity.uid,
    );
    const displacedPath =
      socket && !isOwnedSocket
        ? `${this.options.socketPath}.preserved-${randomBytes(8).toString("hex")}`
        : undefined;
    if (displacedPath) await rename(this.options.socketPath, displacedPath);
    try {
      await new Promise<void>((resolve, reject) =>
        this.server.close((error) => (error ? reject(error) : resolve())),
      );
    } finally {
      if (displacedPath) {
        try {
          await link(displacedPath, this.options.socketPath);
          await unlink(displacedPath);
        } catch {
          // Keep the displaced entry recoverable if safe restoration is impossible.
        }
      } else if (isOwnedSocket) {
        const remaining = await lstat(this.options.socketPath).catch(() => undefined);
        if (
          identity &&
          remaining?.isSocket() &&
          remaining.dev === identity.dev &&
          remaining.ino === identity.ino &&
          remaining.uid === identity.uid
        )
          await unlink(this.options.socketPath).catch(() => undefined);
      }
    }
  }

  private handle(socket: Socket): void {
    if (
      this.stopped ||
      this.activeConnections >=
        (this.options.maxConnections ?? TERMINAL_HOOK_LAUNCH_MAX_CONNECTIONS)
    ) {
      socket.destroy();
      return;
    }
    this.activeConnections += 1;
    const deadline = setTimeout(
      () => socket.destroy(),
      this.options.deadlineMs ?? TERMINAL_HOOK_LAUNCH_DEADLINE_MS,
    );
    let bytes = Buffer.alloc(0);
    let handled = false;
    socket.on("data", (chunk: Buffer) => {
      if (handled) {
        socket.destroy();
        return;
      }
      bytes = Buffer.concat([bytes, chunk]);
      if (bytes.length > TERMINAL_HOOK_LAUNCH_MAX_FRAME_BYTES) {
        socket.destroy();
        return;
      }
      const newline = bytes.indexOf(10);
      if (newline < 0) return;
      if (newline !== bytes.length - 1) {
        socket.destroy();
        return;
      }
      handled = true;
      socket.pause();
      let line: string;
      try {
        line = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, newline));
      } catch {
        socket.destroy();
        return;
      }
      void this.respond(socket, line);
    });
    socket.once("close", () => {
      clearTimeout(deadline);
      this.activeConnections -= 1;
    });
    socket.once("error", () => socket.destroy());
    socket.resume();
  }

  private async respond(socket: Socket, line: string): Promise<void> {
    try {
      const reply = await this.grants.prepare(JSON.parse(line), () => !socket.destroyed);
      if (!reply) {
        socket.destroy();
        return;
      }
      socket.end(`${JSON.stringify({ args: reply.args, env: reply.env })}\n`);
    } catch {
      socket.destroy();
    }
  }
}
