import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { verifyRemotePublication } from "../workspace-access/WorkspacePublication.remote.fixture.ts";
import { openNativeScoped, pinnedLoopback, qualify } from "./sshWorkspaceScoped.live.fixture.ts";

// Real private OpenSSH and two independently authenticated native agent processes.
// A fixed fixture key command substitutes for a deployed managed launch. The
// response is lost at the client's receive boundary, not by corrupting the wire.
it.runIf(qualify && process.arch === "arm64")(
  "reconciles one native publication after losing its ACK over pinned SSH",
  async () => {
    const server = await pinnedLoopback();
    const source = join(server.workspace, "source");
    const destination = join(server.workspace, "destination");
    const content = randomBytes(256 * 1024 + 57);
    await writeFile(source, content, { flag: "wx", mode: 0o600 });
    const target = `ssh:host=127.0.0.1&port=${server.target.port}&transport=agent`;
    await verifyRemotePublication({
      db: join(server.dir, "server.sqlite"),
      target,
      source,
      destination,
      content,
      platform: "darwin",
      connect: async () => {
        const child = await openNativeScoped(server);
        expect(child.executionTargetId).toBe(target);
        return child;
      },
    });
    expect(await server.authenticated()).toBe(true);
    expect((await readFile(source)).equals(content)).toBe(true);
    expect((await readFile(destination)).equals(content)).toBe(true);
  },
  60000,
);
