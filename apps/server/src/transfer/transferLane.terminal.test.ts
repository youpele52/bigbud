import { randomBytes } from "node:crypto";
import { mkdtemp, mkdir, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { expect, it } from "vitest";
import type {
  TransferPublished,
  TransferSnapshot,
} from "@bigbud/contracts/transfer/transfer.schema.ts";
import { resolveLocalWorkspaceWatchAgentBinary } from "../remote-agent/localWorkspaceWatchAgent.binary.ts";
import { RemoteAgentConnection } from "../remote-agent/remoteAgentConnection.ts";
import { runTransferExecution } from "./transferExecution.ts";
import { openRemoteTransferLane } from "./transferLane.ts";
import { makeResolvedTransferSpec } from "./transferResolvedSpec.ts";

it.skipIf(process.platform === "win32").each([8 * 1024 * 1024 - 1, 11 * 1024 * 1024])(
  "publishes a terminal folder with a %i-byte file under the isolated receiver home",
  async (size) => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "bigbud-terminal-transfer-")));
    try {
      const home = join(root, "home");
      const workspaceRoot = join(root, "workspace");
      const source = join(root, "source folder");
      for (const dir of [home, workspaceRoot, source]) await mkdir(dir, { mode: 0o700 });
      const payload = randomBytes(size);
      await writeFile(join(source, "bytes"), payload);
      const binaryPath = resolveLocalWorkspaceWatchAgentBinary();
      const proxy = {
        openDedicated: async () => {
          const connection = RemoteAgentConnection.local({
            binaryPath,
            args: ["--ephemeral"],
            env: { ...process.env, HOME: home },
          });
          try {
            return {
              connection,
              hello: await connection.handshake(),
              close: () => connection.gracefulClose(),
            };
          } catch (error) {
            await connection.gracefulClose();
            throw error;
          }
        },
      };
      const transferId = randomBytes(16).toString("hex");
      const executionTargetId = "ssh:terminal-test";
      const spec = makeResolvedTransferSpec({
        transferId,
        sources: [{ kind: "local", paths: [source] }],
        destination: { kind: "workspace", executionTargetId, workspaceRoot, relativePaths: ["."] },
        direction: "upload",
        placement: "terminalStaging",
        kind: "agent",
      });
      const initial: TransferSnapshot = {
        transferId,
        state: "queued",
        bytesDone: 0,
        bytesTotal: 0,
        filesDone: 0,
        filesTotal: 0,
        savedByDelta: 0,
        warnings: [],
        published: [],
      };
      const entries: TransferPublished[] = [];
      const events: string[] = [];
      await runTransferExecution({
        spec,
        resume: false,
        signal: AbortSignal.timeout(45_000),
        proxy,
        laneFactory: {
          local: () => openRemoteTransferLane(proxy, "sender"),
          remote: (id) => openRemoteTransferLane(proxy, id),
        },
        callbacks: {
          transition: async (event) => {
            events.push(event.type);
          },
          progress: async () => initial,
          publish: async (published) => {
            entries.push(...published);
          },
          lanes: () => {},
        },
      });
      expect(events).toContain("commitAcknowledged");
      expect(entries).toHaveLength(1);
      const output = entries[0]!.destinationPath;
      const scope = basename(dirname(dirname(output)));
      expect(scope).toMatch(/^[a-f0-9]{32}$/u);
      expect(relative(home, output)).toBe(`.bigbud/transfers/${scope}/${transferId}/source folder`);
      expect((await readFile(join(output, "bytes"))).equals(payload)).toBe(true);
      expect(await readdir(workspaceRoot)).toEqual([]);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  },
  90_000,
);
