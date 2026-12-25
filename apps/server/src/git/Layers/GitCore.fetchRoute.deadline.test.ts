import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { routeSelectedFetch } from "./GitCore.fetchRoute.ts";

/**
 * Git waits on the network in a helper process (`git-remote-http`, `ssh`) that shares its pipes.
 * The remote here accepts connections and never answers, like a host behind a dead network.
 */
describe.skipIf(process.platform === "win32")("fetch deadline against a silent remote", () => {
  let root: string;
  let server: Server;
  let port: number;
  const open = new Set<Socket>();

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "bb-fetch-deadline-"));
    execFileSync("git", ["init", "-q", root]);
    server = createServer((socket) => {
      open.add(socket);
      // A killed helper may reset the connection.
      socket.on("error", () => undefined);
      socket.resume();
      socket.once("close", () => open.delete(socket));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    port = typeof address === "object" && address ? address.port : 0;
  });

  afterEach(async () => {
    for (const socket of open) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
    rmSync(root, { recursive: true, force: true });
  });

  it.each(["http", "ssh"])(
    "stops an %s fetch and its helper at the deadline",
    async (scheme) => {
      const url = `${scheme}://127.0.0.1:${port}/repo.git`;
      execFileSync("git", ["-C", root, "remote", "add", "origin", url]);
      const startedAt = performance.now();
      const error = await routeSelectedFetch(
        {
          operands: { cwd: root, remoteName: "origin", refspecs: [], timeoutMs: 1_500 },
          owner: undefined,
          targets: async () => [],
        },
        new AbortController().signal,
      ).catch((cause: unknown) => cause);

      expect(String(error)).toContain("Git fetch timed out.");
      expect(performance.now() - startedAt).toBeLessThan(8_000);
      // The helper held the only connection, so the remote seeing it close proves it is gone.
      await expect.poll(() => open.size, { timeout: 3_000 }).toBe(0);
    },
    20_000,
  );
});
