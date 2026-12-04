import { randomBytes } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { createConnection, createServer, type Socket } from "node:net";
import { join } from "node:path";

import {
  authenticatedPayload,
  readFrames,
  sendFrame,
  signedEnvelope,
} from "./loopbackControl.frames.ts";

/**
 * Windows transport for the backend drain control (W3.4). Windows has no owner-only Unix
 * socket, so the drain uses the same pattern as the desktop ownership handoff: a loopback TCP
 * listener on `127.0.0.1`, authenticated by an HMAC challenge-response over the per-start
 * token stored in this account's private bigbud state directory. The token never crosses the
 * wire and the reply is authenticated too, so a process squatting the port learns nothing and
 * cannot forge a `drained` answer. The port is published in `backend-drain.endpoint`.
 *
 * NOT NATIVELY VERIFIED: this path has only run under injected `win32` on macOS/Linux. It is
 * off unless `BIGBUD_WINDOWS_BACKEND_DRAIN=1` is set for both the desktop and its backend; with
 * the gate off the desktop updater keeps its existing Windows install path.
 *
 * @module backendDrain.windows
 */
export const BACKEND_DRAIN_WINDOWS_ENV = "BIGBUD_WINDOWS_BACKEND_DRAIN";
export const BACKEND_DRAIN_ENDPOINT_FILE = "backend-drain.endpoint";
const DOMAIN = "bigbud.backend-drain.v1";
const TOKEN = /^[a-f0-9]{64}$/;

export function windowsBackendDrainEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[BACKEND_DRAIN_WINDOWS_ENV] === "1";
}

/** Atomic, so a client never reads a partial endpoint. */
export async function writeBackendDrainEndpoint(directory: string, port: number): Promise<void> {
  const path = join(directory, BACKEND_DRAIN_ENDPOINT_FILE);
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify({ v: 1, port })}\n`, { mode: 0o600 });
  await rename(temporary, path);
}

export async function removeBackendDrainEndpoint(directory: string): Promise<void> {
  await rm(join(directory, BACKEND_DRAIN_ENDPOINT_FILE), { force: true });
}

/** The published loopback port, or `undefined` when absent or malformed. */
export async function readBackendDrainEndpoint(directory: string): Promise<number | undefined> {
  const raw = await readFile(join(directory, BACKEND_DRAIN_ENDPOINT_FILE), "utf8").catch(
    () => undefined,
  );
  if (raw === undefined || raw.length > 256) return undefined;
  try {
    const value = JSON.parse(raw) as { v?: unknown; port?: unknown };
    return value.v === 1 &&
      Number.isInteger(value.port) &&
      (value.port as number) > 0 &&
      (value.port as number) < 65_536
      ? (value.port as number)
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Serves one authenticated request per connection. `handle` receives the verified request
 * payload; its result is the signed reply. A bad MAC never reaches `handle`.
 */
export async function listenBackendDrainLoopback(input: {
  readonly token: string;
  /** Whole-connection bound: admission plus the longest drain wait plus a flush allowance. */
  readonly connectionLifetimeMs: number;
  readonly maxClients: number;
  readonly handle: (payload: unknown) => Promise<unknown>;
}): Promise<{ readonly port: number; readonly close: () => Promise<void> }> {
  if (!TOKEN.test(input.token)) throw new Error("The backend drain token is malformed.");
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    if (sockets.size >= input.maxClients) {
      socket.destroy();
      return;
    }
    sockets.add(socket);
    const timer = setTimeout(() => socket.destroy(), input.connectionLifetimeMs);
    socket.once("close", () => {
      clearTimeout(timer);
      sockets.delete(socket);
    });
    socket.on("error", () => {});
    void (async () => {
      const challenge = randomBytes(32).toString("hex");
      sendFrame(socket, { challenge });
      for await (const raw of readFrames(socket)) {
        const payload: unknown = JSON.parse(
          authenticatedPayload(DOMAIN, input.token, challenge, raw),
        );
        const result = await input.handle(payload);
        if (socket.destroyed) return;
        sendFrame(socket, signedEnvelope(DOMAIN, input.token, challenge, { result }));
        socket.end();
      }
    })().catch(() => socket.destroy());
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  server.on("error", () => {});
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("control_unavailable");
  return {
    port: address.port,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}

/** One authenticated request; resolves with the server's verified `result`. */
export async function requestBackendDrainLoopback(input: {
  readonly port: number;
  readonly token: string;
  readonly request: unknown;
  readonly timeoutMs: number;
}): Promise<unknown> {
  const socket = createConnection({ host: "127.0.0.1", port: input.port });
  const timer = setTimeout(
    () => socket.destroy(new Error("backend_drain_timeout")),
    input.timeoutMs,
  );
  let challenge: string | undefined;
  try {
    for await (const raw of readFrames(socket)) {
      if (!challenge) {
        const hello = JSON.parse(raw) as { challenge?: unknown };
        if (typeof hello.challenge !== "string" || !TOKEN.test(hello.challenge))
          throw new Error("owner_unverified");
        challenge = hello.challenge;
        sendFrame(socket, signedEnvelope(DOMAIN, input.token, challenge, input.request));
      } else {
        const reply = JSON.parse(authenticatedPayload(DOMAIN, input.token, challenge, raw)) as {
          result?: unknown;
        };
        return reply.result;
      }
    }
    throw new Error("backend_drain_connection_closed");
  } finally {
    clearTimeout(timer);
    socket.destroy();
  }
}
