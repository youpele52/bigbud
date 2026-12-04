import { createConnection } from "node:net";

import type { SshOwnerClientBoundTarget } from "../../../ssh/sshOwnerClient.client.session.types.ts";
import type { SshOwnerOpencodeState } from "../../../ssh/sshOwnerClient.codec.opencode.ts";

export const refused = (port: number) =>
  new Promise<void>((resolve, reject) => {
    const socket = createConnection({ host: "127.0.0.1", port });
    socket.setTimeout(1_000, () => socket.destroy(new Error("probe timed out")));
    socket.once("error", reject);
    socket.once("connect", () => {
      socket.destroy();
      resolve();
    });
  });

export const info = (port: number, password?: string) =>
  fetch(`http://127.0.0.1:${port}/api/info`, {
    ...(password === undefined
      ? {}
      : {
          headers: {
            authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`,
          },
        }),
    signal: AbortSignal.timeout(2_000),
  });

/** Records each target's owner states without changing what the owner sees. */
export function recording(bound: SshOwnerClientBoundTarget, states: SshOwnerOpencodeState[]) {
  const record = (state: SshOwnerOpencodeState) => {
    states.push(state);
    return state;
  };
  return Object.assign(Object.create(bound) as SshOwnerClientBoundTarget, {
    openOpencodeV2: async (...args: Parameters<SshOwnerClientBoundTarget["openOpencodeV2"]>) =>
      record(await bound.openOpencodeV2(...args)),
    opencodeV2Status: async (...args: Parameters<SshOwnerClientBoundTarget["opencodeV2Status"]>) =>
      record(await bound.opencodeV2Status(...args)),
  });
}
