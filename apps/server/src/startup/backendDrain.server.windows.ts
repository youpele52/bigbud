import { lstat, mkdir, rm, writeFile } from "node:fs/promises";

import {
  BackendDrainControlUnavailableError,
  backendDrainControlPaths,
  listenBackendDrainLoopback,
  removeBackendDrainEndpoint,
  writeBackendDrainEndpoint,
} from "@bigbud/shared/backendDrain.client";

import {
  BACKEND_DRAIN_CONNECTION_LIFETIME_MS,
  parseBackendDrainRequest,
  type BackendDrainRequest,
  type BackendDrainResponse,
} from "./backendDrain.protocol.ts";

/**
 * Windows drain control (W3.4): the same request validation and handler as the Unix socket,
 * over the authenticated loopback transport in `@bigbud/shared/backendDrain.client`. The HMAC
 * handshake proves the token, so the verified payload carries no token and the server inserts
 * its own before the shared parser runs. NOT NATIVELY VERIFIED; the caller gates it behind
 * `BIGBUD_WINDOWS_BACKEND_DRAIN=1`.
 *
 * @module backendDrain.server.windows
 */
const failure = (code: "invalid-request" | "failed", message: string): BackendDrainResponse => ({
  v: 1,
  ok: false,
  error: { code, message },
});

export async function startWindowsBackendDrainControlServer(input: {
  readonly stateDir: string;
  readonly token: string;
  readonly handle: (request: BackendDrainRequest) => Promise<BackendDrainResponse>;
}): Promise<{ readonly close: () => Promise<void> }> {
  const { directory, tokenPath } = backendDrainControlPaths(input.stateDir);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const info = await lstat(directory);
  if (!info.isDirectory() || info.isSymbolicLink())
    throw new BackendDrainControlUnavailableError(`${directory} must be a real directory.`);
  await writeFile(tokenPath, `${input.token}\n`, { mode: 0o600 });
  const listener = await listenBackendDrainLoopback({
    token: input.token,
    maxClients: 4,
    connectionLifetimeMs: BACKEND_DRAIN_CONNECTION_LIFETIME_MS,
    handle: async (payload) => {
      if (typeof payload !== "object" || payload === null || Array.isArray(payload))
        return failure("invalid-request", "Request must be a JSON object.");
      if (Object.hasOwn(payload, "token"))
        return failure("invalid-request", "Request contains unsupported fields.");
      const parsed = parseBackendDrainRequest({ ...payload, token: input.token });
      if ("error" in parsed) return failure("invalid-request", parsed.error);
      return input
        .handle(parsed)
        .catch((cause: unknown) =>
          failure("failed", cause instanceof Error ? cause.message : "Drain failed."),
        );
    },
  });
  try {
    await writeBackendDrainEndpoint(directory, listener.port);
  } catch (cause) {
    await listener.close();
    throw cause;
  }
  return {
    close: async () => {
      await listener.close();
      await removeBackendDrainEndpoint(directory);
      await rm(tokenPath, { force: true });
    },
  };
}
