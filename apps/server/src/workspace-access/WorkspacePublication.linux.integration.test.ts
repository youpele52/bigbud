import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "vitest";
import { RemoteAgentConnection } from "../remote-agent/remoteAgentConnection.ts";
import { images, docker } from "./WorkspaceLinuxOwners.fixture.ts";
import { verifyRemotePublication } from "./WorkspacePublication.remote.fixture.ts";

// The scratch fixture supplies /state (0700, uid 65534) on the private overlay.
// A recreated tmpfs output after restart deliberately cannot be the evidence.
it.runIf(process.env.BIGBUD_TEST_SCOPED_LINUX_RECEIPTS === "1")(
  "uses only the Linux owner receipt across a scoped process restart",
  async () => {
    const image = images?.[0];
    const binaryPath = docker;
    if (!binaryPath || !image || !/^sha256:[a-f0-9]{64}$/u.test(image))
      throw new Error("local immutable image required");
    const host = ["--host", "unix:///var/run/docker.sock"];
    const run = (args: string[]) =>
      execFileSync(binaryPath, [...host, ...args], { encoding: "utf8", timeout: 15000 }).trim();
    const tag = randomUUID();
    const root = await mkdtemp(join(tmpdir(), "scoped-receipt-"));
    let container = "";
    try {
      container = run([
        "create",
        "--label",
        `fixture=${tag}`,
        "--pull=never",
        "--network=none",
        "--cap-drop=ALL",
        "--security-opt=no-new-privileges",
        "--user=65534:65534",
        "--tmpfs",
        "/scratch:rw,noexec,nosuid,nodev,uid=65534,gid=65534,mode=0700,size=4m",
        "--env",
        "BIGBUD_SCOPED_PUBLICATION_DIR=/state",
        "-i",
        image,
        "/agent",
        "--scoped-workspace",
      ]);
      if (!/^[a-f0-9]{64}$/u.test(container)) throw new Error("container required");
      await verifyRemotePublication({
        db: join(root, "server.sqlite"),
        target: "ssh:host=fixture&transport=agent",
        source: "/fixture/original",
        destination: "/scratch/new",
        content: Buffer.from([0, 255, 1, 2, 3]),
        connect: async () => ({
          connection: RemoteAgentConnection.local({
            binaryPath,
            args: [...host, "start", "-ai", container],
          }),
        }),
      });
    } finally {
      try {
        if (
          /^[a-f0-9]{64}$/u.test(container) &&
          run([
            "inspect",
            "--type=container",
            "--format",
            '{{index .Config.Labels "fixture"}}',
            container,
          ]) === tag
        )
          run(["rm", "-f", container]);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }
  },
  60000,
);
