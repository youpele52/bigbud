import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";

import type { RemoteOhMyPi } from "./Remote.ts";
import { killProcessTree } from "../../../utils/killProcessTree.ts";
import { DEFAULT_OH_MY_PI_BINARY_PATH, ohMyPiEnv } from "./Cli.ts";
import { OhMyPiDecoder, type OhMyPiFrame } from "./RpcProcess.frames.ts";

export type { OhMyPiFrame } from "./RpcProcess.frames.ts";

export interface OhMyPiProcess {
  request(command: OhMyPiFrame): Promise<unknown>;
  send(frame: OhMyPiFrame): void;
  close(): void | Promise<void>;
}

export interface OhMyPiProcessOptions {
  binaryPath: string;
  env?: NodeJS.ProcessEnv;
  remote?: RemoteOhMyPi | undefined;
  cwd: string;
  args: readonly string[];
  signal?: AbortSignal;
  onFrame(frame: OhMyPiFrame, send: OhMyPiProcess["send"]): void;
  onExit(code: number | null, signal: NodeJS.Signals | null): void;
}

interface Pending {
  command: string;
  resolve(data: unknown): void;
  reject(error: Error): void;
  timer: NodeJS.Timeout;
}

export async function spawnOhMyPi(options: OhMyPiProcessOptions): Promise<OhMyPiProcess> {
  const grouped = process.platform !== "win32";
  options.signal?.throwIfAborted();
  const args = options.args.includes("--mode")
    ? options.args
    : ["--mode", "rpc-ui", ...options.args];
  if (options.remote && options.remote.cwd !== options.cwd)
    throw new Error("OMP remote cwd mismatch");
  const lease = options.remote?.start();
  let cancellation: Promise<void> | undefined;
  const cancel = () => {
    if (lease) cancellation ??= lease.cancel().catch(() => undefined);
  };
  let session;
  if (lease) {
    options.signal?.addEventListener("abort", cancel, { once: true });
    try {
      session = await lease.ready;
    } catch (error) {
      await lease.cancel();
      throw error;
    } finally {
      options.signal?.removeEventListener("abort", cancel);
    }
  }
  const child = options.remote
    ? undefined
    : spawn(options.binaryPath.trim() || DEFAULT_OH_MY_PI_BINARY_PATH, args, {
        cwd: options.cwd,
        env: options.env ?? ohMyPiEnv(),
        detached: grouped,
        windowsHide: true,
        stdio: "pipe",
      });
  const pipes = session ?? child;
  if (!pipes) throw new Error("Missing OMP transport");
  const { stdin, stdout, stderr } = pipes;
  const terminated = child
    ? new Promise<void>((resolve) => child.once("close", () => resolve()))
    : session?.exit.then(
        () => undefined,
        () => undefined,
      );
  const decoder = new OhMyPiDecoder();
  const pending = new Map<string, Pending>();
  let limit = 0;
  let closed = false;
  let started = false;
  let resolveReady: () => void;
  let rejectReady: (error: Error) => void;
  const ready = new Promise<void>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  const startup = setTimeout(() => stop(new Error("OMP startup timed out")), 30_000);

  function kill(signal: NodeJS.Signals) {
    if (!child?.pid) return;
    if (!grouped) return killProcessTree(child, signal);
    try {
      process.kill(-child.pid, signal);
    } catch {
      /* The process group already exited. */
    }
  }

  const abort = () => stop(new Error("OMP aborted"));
  options.signal?.addEventListener("abort", abort, { once: true });

  function stop(error: Error) {
    if (closed) return;
    options.signal?.removeEventListener("abort", abort);
    closed = true;
    clearTimeout(startup);
    rejectReady(error);
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    pending.clear();
    stdin.end();
    cancel();
    if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
    kill("SIGTERM");
    const escalation = setTimeout(() => kill("SIGKILL"), 1500);
    escalation.unref();
    child.once("exit", () => clearTimeout(escalation));
  }

  let closing: Promise<void> | undefined;
  function close() {
    stop(new Error("OMP closed"));
    return (closing ??= Promise.all([terminated, cancellation]).then(() => undefined));
  }
  function send(frame: OhMyPiFrame) {
    if (closed || !stdin.writable) throw new Error("OMP process closed");
    const line = JSON.stringify(frame) + "\n";
    if (Buffer.byteLength(line) + stdin.writableLength > limit)
      throw new Error("OMP input exceeds byte budget");
    stdin.write(line);
  }

  async function request(command: OhMyPiFrame) {
    if (pending.size >= 128) throw new Error("Too many pending OMP requests");
    const id = command.id ?? randomUUID();
    if (typeof id !== "string" || !id || pending.has(id))
      throw new Error("Invalid or duplicate OMP request ID");
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => stop(new Error("OMP request timed out")), 60_000);
      pending.set(id, { command: command.type, resolve, reject, timer });
      try {
        send({ ...command, id });
      } catch (error) {
        pending.delete(id);
        clearTimeout(timer);
        reject(error);
      }
    });
  }

  function receive(frame: OhMyPiFrame) {
    if (closed) return;
    if (!limit && frame.type === "ready") {
      limit = decoder.negotiate(frame);
      resolveReady();
      return;
    }
    if (!limit || frame.type === "ready") throw new Error("Unexpected OMP startup frame");
    if (frame.type !== "response") {
      options.onFrame(frame, send);
      return;
    }
    const entry = typeof frame.id === "string" ? pending.get(frame.id) : undefined;
    if (!entry || typeof frame.id !== "string") {
      if (frame.command === "parse") throw new Error("OMP rejected RPC input");
      return;
    }
    if (entry.command !== frame.command || typeof frame.success !== "boolean")
      throw new Error("Invalid OMP response");
    pending.delete(frame.id);
    clearTimeout(entry.timer);
    if (frame.success) {
      if (entry.command === "negotiate_protocol") decoder.negotiated = true;
      entry.resolve(frame.data);
    } else
      entry.reject(new Error(typeof frame.error === "string" ? frame.error : "OMP request failed"));
  }

  child?.on("error", stop);
  stdin.on("error", stop);
  stderr.on("error", stop).resume();
  stdout.on("error", stop).on("data", (input: Buffer) => {
    if (closed) return;
    try {
      decoder.push(input, receive);
    } catch {
      stop(new Error("Invalid OMP RPC stream"));
    }
  });
  stdout.once("end", () => {
    try {
      decoder.finish();
    } catch {
      stop(new Error("Incomplete OMP stream"));
      return;
    }
    stop(new Error("OMP stream ended"));
  });
  child?.once("exit", () => {
    if (grouped) kill("SIGKILL");
  });
  child?.once("close", (code, signal) => {
    stop(new Error("OMP exited"));
    if (started) options.onExit(code, signal);
  });

  if (session) {
    const exited = (code: number | null) => {
      stop(new Error("Remote OMP lease ended"));
      if (started) options.onExit(code, null);
    };
    void session.exit.then(
      (result) => exited(result.kind === "exited" ? result.code : null),
      () => exited(null),
    );
  }
  if (options.signal?.aborted) abort();
  try {
    await ready;
    const protocol = await request({ type: "negotiate_protocol", protocolVersion: 2 });
    if (
      !decoder.negotiated ||
      !protocol ||
      typeof protocol !== "object" ||
      !("protocolVersion" in protocol) ||
      protocol.protocolVersion !== 2
    )
      throw new Error("OMP RPC v2 negotiation failed");
    const state = await request({ type: "get_state" });
    if (!state || typeof state !== "object" || Array.isArray(state) || closed)
      throw new Error("Invalid OMP state");
    clearTimeout(startup);
    started = true;
    return { request, send, close };
  } catch (error) {
    await close();
    throw error;
  }
}
