import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { validateRemoteAgentRuntime } from "../remote-agent/remoteAgentRuntime.ts";
import { productionTerminalRuntime } from "./sshOwnerProductionTerminal.lazy.ts";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

/**
 * Found live in a packaged preview run from a release folder: the synthetic runtime's
 * socket path was derived from the install directory, exceeded the 107-byte Unix socket
 * limit, and failed every SSH terminal with a message that blamed the host.
 */
describe("native SSH owner terminal runtime", () => {
  it("is valid wherever bigbud is installed, including long paths with spaces", async () => {
    const root = await mkdtemp(join(await realpath(tmpdir()), "bb-runtime-path-"));
    roots.push(root);
    const install = join(
      root,
      "release/0.4.1-preview.111-arm64/mac-arm64/bigbud preview.app",
      "Contents/Resources/server/ssh-owner/bin",
    );
    await mkdir(install, { recursive: true });
    const artifact = join(install, "bigbud-ssh-owner");
    await writeFile(artifact, "owner");
    expect(Buffer.byteLength(join(install, "supervisor.sock"))).toBeGreaterThan(107);
    const runtime = productionTerminalRuntime(artifact);
    expect(() => validateRemoteAgentRuntime(runtime)).not.toThrow();
    expect(runtime.binaryPath).toBe(artifact);
    expect(runtime.generation).toBe("production-ssh-owner");
  });
});
