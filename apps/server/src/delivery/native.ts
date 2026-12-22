import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { dirname } from "node:path";
import { resolveMaintenanceBinary } from "../maintenance/nativePaths.ts";
import {
  WORKER_MAX_FRAME_BYTES,
  WORKER_MAX_MESSAGE_BYTES,
  WORKER_PROTOCOL_MAJOR,
  WORKER_PROTOCOL_MINOR,
  WorkerId,
  WorkerMessageKind,
  decodeWorkerFrame,
  encodeWorkerFrame,
  encodeWorkerJson,
  parseWorkerJson,
  type WorkerCapability,
  type WorkerEnvelope,
} from "./workerProtocol.ts";

export class NativeWorkerUnavailable extends Error {}

type WorkerName = "bigbud-maintenance" | "bigbud-delivery";
export type NativeRequest = (input: Record<string, unknown>) => Promise<unknown>;
const capabilities: Record<WorkerName, WorkerCapability> = {
  "bigbud-delivery": { name: "delivery.v1", major: 1, minor: 1 },
  "bigbud-maintenance": { name: "maintenance.v1", major: 1, minor: 1 },
};

const passedOn = new Set([
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "LANG",
  "TMPDIR",
  "TEMP",
  "TMP",
  "SystemRoot",
  "USERPROFILE",
  "LOCALAPPDATA",
  "APPDATA",
  // Installers download through the user's network settings. A proxy login is a secret: the worker
  // passes it on to the installer and removes it from anything it reports.
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "all_proxy",
  "no_proxy",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "NODE_EXTRA_CA_CERTS",
  "CURL_CA_BUNDLE",
  // A Linux service manager for the user's own services is reached through these.
  "XDG_RUNTIME_DIR",
  "DBUS_SESSION_BUS_ADDRESS",
]);
/** An explicit allowlist, so updater overrides and bigbud's own values never reach an installer. */
export const workerEnvironment = (source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv =>
  Object.fromEntries(
    Object.entries(source).filter(([key]) => passedOn.has(key) || key.startsWith("LC_")),
  );

/** A bounded private stream per verified worker. Never replay requests across a
 * child generation (a lost response may have followed a committed effect). */
export function nativeWorker(
  name: WorkerName,
  resolve = resolveMaintenanceBinary,
  /** Only the installer worker gets the update journal; it locks this directory. */
  stateDirectory?: string,
) {
  const worker = name === "bigbud-delivery" ? WorkerId.Delivery : WorkerId.Maintenance;
  let child: ChildProcessWithoutNullStreams | undefined;
  let opening: Promise<ChildProcessWithoutNullStreams> | undefined;
  let closed = false;
  let generation = 0;
  const requests = new Map<
    string,
    { resolve: (value: unknown) => void; reject: (cause: Error) => void }
  >();
  const disconnect = (proc: ChildProcessWithoutNullStreams) => {
    if (child !== proc) return;
    child = undefined;
    if (proc.exitCode === null && !proc.killed) proc.kill("SIGKILL");
    for (const request of requests.values())
      request.reject(new Error("Native service disconnected"));
    requests.clear();
  };
  async function start() {
    const path = await resolve(name);
    if (!path || closed || generation >= Number.MAX_SAFE_INTEGER)
      throw new NativeWorkerUnavailable("Native service unavailable");
    generation += 1;
    const currentGeneration = generation;
    const proc = spawn(
      path,
      name === "bigbud-maintenance"
        ? [
            "--owner-generation",
            String(currentGeneration),
            ...(stateDirectory ? ["--state-dir", stateDirectory] : []),
          ]
        : [],
      {
        cwd: dirname(path),
        stdio: "pipe",
        shell: false,
        windowsHide: true,
        env: workerEnvironment(),
      },
    );
    child = proc;
    proc.once("error", () => disconnect(proc));
    proc.once("close", () => disconnect(proc));
    proc.stdin.on("error", () => disconnect(proc));
    proc.stdout.on("error", () => disconnect(proc));
    proc.stderr.resume();
    let buffer = Buffer.alloc(0);
    let handshake = false;
    let resolveHandshake!: () => void;
    let rejectHandshake!: (error: Error) => void;
    const ready = new Promise<void>((resolve, reject) => {
      resolveHandshake = resolve;
      rejectHandshake = reject;
    });
    proc.once("close", () => rejectHandshake(new Error("Native service exited before handshake")));
    proc.once("error", () => rejectHandshake(new Error("Native service failed to start")));
    proc.stdout.on("data", (chunk: Buffer) => {
      if (proc !== child) return;
      if (buffer.length + chunk.length > (WORKER_MAX_FRAME_BYTES + 4) * 32) return disconnect(proc);
      buffer = Buffer.concat([buffer, chunk]);
      try {
        while (buffer.length >= 4) {
          const length = buffer.readUInt32BE(0);
          if (length <= 0 || length > WORKER_MAX_FRAME_BYTES) return disconnect(proc);
          if (buffer.length < length + 4) break;
          const frame = decodeWorkerFrame(buffer.subarray(0, length + 4));
          buffer = buffer.subarray(length + 4);
          if (
            frame.worker !== worker ||
            frame.generation !== currentGeneration ||
            frame.protocolMajor !== WORKER_PROTOCOL_MAJOR ||
            frame.protocolMinor > WORKER_PROTOCOL_MINOR ||
            frame.maxMessageBytes > WORKER_MAX_MESSAGE_BYTES
          )
            return disconnect(proc);
          if (!handshake) {
            if (
              frame.kind !== WorkerMessageKind.Hello ||
              frame.requestId !== helloId ||
              frame.jsonPayload.length ||
              frame.maxMessageBytes !== WORKER_MAX_FRAME_BYTES ||
              !frame.capabilities.some(
                (item) =>
                  item.name === capabilities[name].name &&
                  item.major === capabilities[name].major &&
                  item.minor >= capabilities[name].minor,
              )
            )
              return disconnect(proc);
            handshake = true;
            resolveHandshake();
            continue;
          }
          if (frame.kind !== WorkerMessageKind.Response || frame.capabilities.length)
            return disconnect(proc);
          const payload = parseWorkerJson<Record<string, unknown>>(frame.jsonPayload);
          if (payload.request_id !== frame.requestId) return disconnect(proc);
          const waiter = requests.get(frame.requestId);
          if (!waiter) return disconnect(proc);
          if (name === "bigbud-delivery") {
            if (payload.version !== 1) return disconnect(proc);
          } else {
            if (payload.protocol_version !== 1 || payload.owner_generation !== currentGeneration)
              return disconnect(proc);
            payload.owner_generation = 1;
          }
          requests.delete(frame.requestId);
          waiter.resolve(payload);
        }
      } catch {
        disconnect(proc);
      }
    });
    const helloId = randomUUID();
    const hello: WorkerEnvelope = {
      protocolMajor: WORKER_PROTOCOL_MAJOR,
      protocolMinor: WORKER_PROTOCOL_MINOR,
      worker,
      kind: WorkerMessageKind.Hello,
      generation: currentGeneration,
      requestId: helloId,
      jsonPayload: new Uint8Array(),
      capabilities: [capabilities[name]],
      maxMessageBytes: WORKER_MAX_FRAME_BYTES,
    };
    proc.stdin.write(encodeWorkerFrame(hello), (error) => {
      if (error) disconnect(proc);
    });
    const timer = setTimeout(() => {
      rejectHandshake(new Error("Native worker handshake timed out"));
      disconnect(proc);
    }, 5_000);
    timer.unref();
    try {
      await ready;
    } catch (error) {
      disconnect(proc);
      throw error;
    } finally {
      clearTimeout(timer);
    }
    return proc;
  }
  const request: NativeRequest = async (input) => {
    if (closed) throw new Error("Native worker stopped");
    const proc = opening
      ? await opening
      : (child ??
        (await (opening = start().finally(() => {
          opening = undefined;
        }))));
    const currentGeneration = generation;
    if (proc !== child || requests.size >= 32) throw new Error("Native service busy");
    const id = randomUUID();
    const payload: Record<string, unknown> = { ...input, request_id: id };
    if (name === "bigbud-maintenance") {
      if (payload.owner_generation !== 1)
        throw new Error("Maintenance request generation is invalid");
      payload.owner_generation = currentGeneration;
    }
    const jsonPayload = encodeWorkerJson(payload);
    if (jsonPayload.length > WORKER_MAX_FRAME_BYTES) throw new Error("Native request too large");
    const frame = encodeWorkerFrame({
      protocolMajor: WORKER_PROTOCOL_MAJOR,
      protocolMinor: WORKER_PROTOCOL_MINOR,
      worker,
      kind: WorkerMessageKind.Request,
      generation: currentGeneration,
      requestId: id,
      jsonPayload,
      capabilities: [],
      maxMessageBytes: WORKER_MAX_FRAME_BYTES,
    });
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(
        () => disconnect(proc),
        // Every action is a quick read or starts a step; no installer depends on this timer.
        15_000,
      );
      requests.set(id, {
        resolve: (value) => {
          clearTimeout(timeout);
          resolve(value);
        },
        reject: (cause) => {
          clearTimeout(timeout);
          reject(cause);
        },
      });
      proc.stdin.write(frame, (error) => {
        if (error) disconnect(proc);
      });
    });
  };
  return {
    request,
    close() {
      closed = true;
      if (child) disconnect(child);
    },
  };
}
