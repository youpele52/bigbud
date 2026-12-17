import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export type NativeWorkerName = "bigbud-maintenance" | "bigbud-delivery";

/** Runs a protocol handshake in a separate process, keeping worker internals out of the build CLI. */
export function verifyNativeWorkerHandshake(binaryPath: string, name: NativeWorkerName): void {
  const runnerPath = fileURLToPath(new URL("./native-worker-smoke.run.ts", import.meta.url));
  const result = spawnSync(
    process.execPath,
    ["--experimental-strip-types", runnerPath, binaryPath, name],
    {
      timeout: 10_000,
      windowsHide: true,
      env: {
        PATH: process.env.PATH ?? "",
        ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
      },
    },
  );
  if (result.error) {
    throw new Error(`${name} could not complete its native protocol handshake`, {
      cause: result.error,
    });
  }
  if (result.status !== 0 || result.signal !== null) {
    throw new Error(`${name} failed its native protocol handshake`);
  }
}
