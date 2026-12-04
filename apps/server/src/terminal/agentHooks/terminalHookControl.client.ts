import { spawn } from "node:child_process";
import type { TerminalHookLaunchInput } from "./terminalHookLaunchBroker.ts";
import {
  TERMINAL_HOOK_CONTROL_DEADLINE_MS,
  TERMINAL_HOOK_CONTROL_STARTUP_DEADLINE_MS,
  TERMINAL_HOOK_CONTROL_MAX_LINE_BYTES,
  TerminalHookControlError,
  type TerminalHookControlChild,
  type TerminalHookControlChildFactory,
  type TerminalHookUpdate,
  boundedId,
  isRecord,
  parseSnapshot,
  parseUpdate,
} from "./terminalHookControl.protocol.ts";

const nativeChildFactory: TerminalHookControlChildFactory = (executable, args) => {
  const child = spawn(executable, [...args], { stdio: ["pipe", "pipe", "ignore"] });
  const listeners = new Set<(error: Error) => void>();
  child.on("error", (error) => listeners.forEach((listener) => listener(error)));
  child.on("exit", (code, signal) => {
    const detail = code === null ? `signal ${signal ?? "unknown"}` : `exit ${code}`;
    listeners.forEach((listener) =>
      listener(new TerminalHookControlError(`Hook controller ${detail}`)),
    );
  });
  return {
    stdin: child.stdin,
    stdout: child.stdout,
    kill: () => void child.kill(),
    finish: () =>
      new Promise<void>((resolve) => {
        if (child.exitCode !== null || child.signalCode !== null) return resolve();
        const timer = setTimeout(() => {
          child.kill();
          resolve();
        }, TERMINAL_HOOK_CONTROL_STARTUP_DEADLINE_MS);
        child.once("close", () => {
          clearTimeout(timer);
          resolve();
        });
        child.stdin.end();
      }),
    onExit: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
};

async function nextLine(chunks: AsyncIterator<Uint8Array>, pending: number[]): Promise<string> {
  while (true) {
    const part = await chunks.next();
    if (part.done) {
      if (pending.length > 0) throw new TerminalHookControlError("Truncated hook controller line");
      throw new TerminalHookControlError("Hook controller closed stdout");
    }
    for (let index = 0; index < part.value.length; index += 1) {
      const byte = part.value[index];
      if (byte === 10) {
        if (pending.length + 1 > TERMINAL_HOOK_CONTROL_MAX_LINE_BYTES)
          throw new TerminalHookControlError("Hook controller line exceeded limit");
        const line = new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(pending));
        pending.length = 0;
        if (index !== part.value.length - 1)
          throw new TerminalHookControlError("Unexpected unsolicited controller output");
        return line;
      }
      pending.push(byte!);
      if (pending.length + 1 > TERMINAL_HOOK_CONTROL_MAX_LINE_BYTES)
        throw new TerminalHookControlError("Hook controller line exceeded limit");
    }
  }
}

function withDeadline<A>(operation: Promise<A>, timeoutMs: number): Promise<A> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new TerminalHookControlError("Hook controller deadline exceeded")),
      timeoutMs,
    );
    operation.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export interface TerminalHookLaunchRegistration {
  readonly capability: string;
  readonly hookEnvironment: Readonly<{
    BIGBUD_TERMINAL_HOOK_CALLBACK_SOCKET: string;
    BIGBUD_TERMINAL_HOOK_TOKEN: string;
    BIGBUD_TERMINAL_HOOK_PANE: string;
    BIGBUD_TERMINAL_HOOK_LAUNCH: string;
  }>;
  /** The full provider child argv computed by the native owner, or null when not instrumented. */
  readonly launchArgs: readonly string[] | null;
}

export interface TerminalHookControlOptions {
  readonly childFactory?: TerminalHookControlChildFactory;
  readonly deadlineMs?: number;
  readonly startupDeadlineMs?: number;
}

/** Request/response client for the private JSON-lines parent/child control stream. */
export class TerminalHookControlClient {
  private readonly chunks: AsyncIterator<Uint8Array>;
  private readonly pendingBytes: number[] = [];
  private readonly removeExitListener: () => void;
  private stopped = false;
  private requestTail: Promise<void> = Promise.resolve();
  private constructor(
    private readonly child: TerminalHookControlChild,
    private readonly deadlineMs: number,
  ) {
    this.chunks = child.stdout[Symbol.asyncIterator]();
    this.removeExitListener = child.onExit((error) => this.stop(error));
  }

  static async start(
    executable: string,
    socketPath: string,
    options: TerminalHookControlOptions = {},
  ): Promise<TerminalHookControlClient> {
    if (!executable || !socketPath)
      throw new TerminalHookControlError("Missing hook controller launch path");
    const child = (options.childFactory ?? nativeChildFactory)(executable, [
      "--terminal-hook-control",
      socketPath,
    ]);
    const client = new TerminalHookControlClient(
      child,
      options.deadlineMs ?? TERMINAL_HOOK_CONTROL_DEADLINE_MS,
    );
    try {
      const greeting = await withDeadline(
        nextLine(client.chunks, client.pendingBytes).then((line) => JSON.parse(line) as unknown),
        options.startupDeadlineMs ??
          options.deadlineMs ??
          TERMINAL_HOOK_CONTROL_STARTUP_DEADLINE_MS,
      );
      if (!isRecord(greeting) || greeting.version !== 1)
        throw new TerminalHookControlError("Unsupported hook controller version");
      return client;
    } catch (error) {
      client.stop(error);
      throw error;
    }
  }

  async register(pane: string, launch: string, completionOnly: boolean): Promise<string> {
    return (await this.registerLaunch(pane, launch, completionOnly)).capability;
  }

  /** Preserve the complete native reply for an explicitly authorized launch bridge. */
  async registerLaunch(
    pane: string,
    launch: string,
    completionOnly: boolean,
    provider?: TerminalHookLaunchInput,
  ): Promise<TerminalHookLaunchRegistration> {
    this.assertIds(pane, launch);
    if (provider?.args.some((argument) => typeof argument !== "string" || argument.length > 4096))
      throw new TerminalHookControlError("Invalid provider launch arguments");
    const reply = await this.requestRaw({
      op: "register",
      pane,
      launch,
      completionOnly,
      ...(provider
        ? {
            provider: provider.provider,
            providerArgs: provider.args,
            ...(provider.cwd ? { cwd: provider.cwd } : {}),
            ...(provider.codexHome ? { codexHome: provider.codexHome } : {}),
          }
        : {}),
    });
    if (isRecord(reply) && reply.refused === true)
      throw new TerminalHookControlError("Hook launch registration refused");
    if (
      !isRecord(reply) ||
      typeof reply.capability !== "string" ||
      !/^[0-9a-f]{64}$/.test(reply.capability) ||
      !isRecord(reply.hookEnvironment)
    )
      return this.fail("Invalid hook launch registration reply");
    const env = reply.hookEnvironment;
    if (
      typeof env.BIGBUD_TERMINAL_HOOK_CALLBACK_SOCKET !== "string" ||
      typeof env.BIGBUD_TERMINAL_HOOK_TOKEN !== "string" ||
      env.BIGBUD_TERMINAL_HOOK_TOKEN !== reply.capability ||
      env.BIGBUD_TERMINAL_HOOK_PANE !== pane ||
      env.BIGBUD_TERMINAL_HOOK_LAUNCH !== launch ||
      (reply.launchArgs !== null &&
        reply.launchArgs !== undefined &&
        (!Array.isArray(reply.launchArgs) ||
          reply.launchArgs.some((argument) => typeof argument !== "string")))
    )
      return this.fail("Invalid hook launch registration details");
    return {
      capability: reply.capability,
      hookEnvironment: {
        BIGBUD_TERMINAL_HOOK_CALLBACK_SOCKET: env.BIGBUD_TERMINAL_HOOK_CALLBACK_SOCKET,
        BIGBUD_TERMINAL_HOOK_TOKEN: env.BIGBUD_TERMINAL_HOOK_TOKEN,
        BIGBUD_TERMINAL_HOOK_PANE: env.BIGBUD_TERMINAL_HOOK_PANE,
        BIGBUD_TERMINAL_HOOK_LAUNCH: env.BIGBUD_TERMINAL_HOOK_LAUNCH,
      },
      launchArgs: Array.isArray(reply.launchArgs) ? (reply.launchArgs as string[]) : null,
    };
  }

  async revoke(pane: string, launch: string): Promise<boolean> {
    this.assertIds(pane, launch);
    const reply = await this.requestRaw({ op: "revoke", pane, launch });
    if (!isRecord(reply) || typeof reply.revoked !== "boolean")
      return this.fail("Invalid hook revoke reply");
    return reply.revoked;
  }

  async snapshot(pane: string): Promise<{
    readonly launch: string;
    readonly snapshot: ReturnType<typeof parseSnapshot>;
  } | null> {
    if (!boundedId(pane)) throw new TerminalHookControlError("Invalid pane identity");
    const reply = await this.requestRaw({ op: "snapshot", pane });
    if (reply === null) return null;
    if (!isRecord(reply) || !boundedId(reply.launch))
      return this.fail("Invalid hook snapshot reply");
    try {
      return { launch: reply.launch, snapshot: parseSnapshot(reply.snapshot) };
    } catch (error) {
      this.stop(error);
      throw error;
    }
  }

  async listenForLaunches(): Promise<string> {
    const response = await this.requestRaw({ op: "listenLaunch" });
    if (!isRecord(response) || typeof response.socketPath !== "string")
      return this.fail("Native launch listener unavailable");
    return response.socketPath;
  }

  async answerLaunch(
    requestId: string,
    reply: { args: readonly string[]; env: Readonly<Record<string, string>> } | null,
  ): Promise<boolean> {
    const response = await this.requestRaw({ op: "answerLaunch", requestId, reply });
    return isRecord(response) && response.sent === true;
  }

  async poll(
    onLaunch?: (id: string, request: unknown) => Promise<void>,
  ): Promise<TerminalHookUpdate | null> {
    const reply = await this.requestRaw({ op: "poll" });
    try {
      if (onLaunch && isRecord(reply) && boundedId(reply.requestId) && "launchRequest" in reply) {
        await onLaunch(reply.requestId, reply.launchRequest);
        return null;
      }
      return parseUpdate(reply);
    } catch (error) {
      this.stop(error);
      throw error;
    }
  }

  async close(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    this.removeExitListener();
    if (this.child.finish) await this.child.finish();
    else this.child.kill();
  }

  private assertIds(pane: string, launch: string): void {
    if (!boundedId(pane) || !boundedId(launch))
      throw new TerminalHookControlError("Invalid hook identity");
  }

  private fail(message: string): never {
    const error = new TerminalHookControlError(message);
    this.stop(error);
    throw error;
  }

  private stop(_reason: unknown): void {
    if (this.stopped) return;
    this.stopped = true;
    this.removeExitListener();
    this.child.kill();
  }

  private requestRaw(command: Record<string, unknown>): Promise<unknown> {
    const execute = async () => {
      if (this.stopped) throw new TerminalHookControlError("Hook controller is stopped");
      const encoded = `${JSON.stringify(command)}\n`;
      if (Buffer.byteLength(encoded) > TERMINAL_HOOK_CONTROL_MAX_LINE_BYTES)
        throw new TerminalHookControlError("Hook controller request exceeded limit");
      try {
        const line = await withDeadline(
          (async () => {
            await new Promise<void>((resolve, reject) => {
              this.child.stdin.write(encoded, (error) => (error ? reject(error) : resolve()));
            });
            return nextLine(this.chunks, this.pendingBytes);
          })(),
          this.deadlineMs,
        );
        const parsed: unknown = JSON.parse(line);
        if (parsed !== null && !isRecord(parsed)) return this.fail("Invalid hook controller reply");
        return parsed;
      } catch (error) {
        this.stop(error);
        throw error;
      }
    };
    const result = this.requestTail.then(execute, execute);
    this.requestTail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}
