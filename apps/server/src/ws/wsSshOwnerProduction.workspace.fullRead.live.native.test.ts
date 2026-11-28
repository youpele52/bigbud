import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import path from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { expect, it } from "vitest";

import { withProductionV2Owner } from "../provider/Layers/OpencodeV2/ServerManager.sshOwner.production.native.fixture.ts";
import { enabled, record, startPrivateSshd } from "../ssh/sshOwnerConnectionStates.live.fixture.ts";
import type { SshOwnerProductionRegistration } from "../ssh/sshOwnerProductionRegistry.ts";
import { unsupportedWorkspaceMutations } from "../workspace-runtime/Services/WorkspaceMutations.ts";
import type { WorkspaceRuntimeShape } from "../workspace-runtime/Services/WorkspaceRuntime.ts";
import { WorkspacePathsLive } from "../workspace/Layers/WorkspacePaths.ts";
import { withWsSshOwnerProductionWorkspace } from "./wsSshOwnerProduction.workspace.ts";

/**
 * E4b live run on the loopback harness (`sshOwnerConnectionStates.live.fixture.ts`: its own
 * sshd, keys and known_hosts; never `~/.ssh`): a real production owner reads a 50 MiB text
 * file whole in 1 MiB parts with the host's digest, decodes Shift_JIS and BOM-less UTF-16,
 * and stops at a binary file's first part. A directory listing issued during the large read
 * is timed to show the owner pipe is shared between parts. Disposable data only.
 */
const pathsLayer = WorkspacePathsLive.pipe(Layer.provide(NodeServices.layer));
const refuse = () => Effect.die(new Error("default runtime reached"));
const base: WorkspaceRuntimeShape = {
  files: {
    listDirectory: refuse,
    readFilePreview: refuse,
    readFileRange: refuse,
    writeFile: refuse,
  },
  search: { searchEntries: refuse, searchFileContents: refuse },
  watch: { watchDirectory: refuse },
};
const MiB = 1024 * 1024;
const SHIFT_JIS = Buffer.from([0x82, 0xb1, 0x82, 0xf1, 0x82, 0xc9, 0x82, 0xbf, 0x82, 0xcd, 0x0a]);
const UTF16_TEXT = "hello, world: こんにちは\r\nsecond line\r\n";
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const megabytes = (value: number) => Math.round((value / MiB) * 10) / 10;

function bigText(size: number) {
  const line = Buffer.from("The quick brown fox jumps over the lazy dog 0123456789.\n");
  const bytes = Buffer.alloc(size);
  for (let offset = 0; offset < size; offset += line.length) line.copy(bytes, offset);
  return bytes;
}

it.skipIf(!enabled)(
  "reads a 50 MiB file, Shift_JIS and BOM-less UTF-16 whole over real SSH",
  { timeout: 300_000 },
  async () => {
    const sshd = await startPrivateSshd(`${process.env.BIGBUD_TEST_SSH_OWNER_LIVE_DIR!}-e4b`);
    await withProductionV2Owner(sshd.target, 1, async ({ handle, targets }) => {
      const { descriptor, cwd } = targets[0]!;
      const bound = handle.target(descriptor, { signal: undefined });
      const trust = await bound.inspectTrust();
      if (trust.state === "approvalRequired") await bound.approveTrust(trust.challenge);
      const registration = {
        handle,
        descriptorFor: async () => descriptor,
      } as unknown as SshOwnerProductionRegistration;
      const files = Effect.runSync(
        withWsSshOwnerProductionWorkspace(
          { workspaceRuntime: base, workspaceMutations: unsupportedWorkspaceMutations },
          { read: () => registration },
        )!.workspaceRuntime.pipe(Effect.provide(pathsLayer)),
      ).files;
      const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);
      const at = (relativePath: string) => ({
        executionTargetId: descriptor.targetId,
        cwd,
        relativePath,
      });

      const big = bigText(50 * MiB);
      await writeFile(path.join(cwd, "big.log"), big);
      await writeFile(path.join(cwd, "jp.txt"), SHIFT_JIS);
      await writeFile(
        path.join(cwd, "utf16.txt"),
        Buffer.from(new Uint16Array(Array.from(UTF16_TEXT, (c) => c.charCodeAt(0))).buffer),
      );
      await writeFile(
        path.join(cwd, "image.dat"),
        Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), bigText(3 * MiB)]),
      );

      global.gc?.();
      const before = process.memoryUsage();
      const started = performance.now();
      const reading = run(files.readFilePreview(at("big.log")));
      await new Promise((resolve) => setTimeout(resolve, 300));
      const listStarted = performance.now();
      await run(files.listDirectory({ executionTargetId: descriptor.targetId, cwd }));
      const listMs = performance.now() - listStarted;
      const preview = await reading;
      const readMs = performance.now() - started;
      const after = process.memoryUsage();
      expect(preview.contents.length).toBe(big.length);
      expect(preview).toMatchObject({
        sizeBytes: big.length,
        truncated: false,
        sha256: sha(big),
        textFormat: { encoding: "utf-8", bom: false, lineEnding: "lf" },
      });

      const jp = await run(files.readFilePreview(at("jp.txt")));
      expect(jp).toMatchObject({
        contents: "こんにちは\n",
        // E4c: no read-only reason for a lossless Shift_JIS file (this composition has no
        // save journal, so it offers no guarded writes either).
        textFormat: { encoding: "shift_jis", bom: false, lineEnding: "lf", lossless: true },
      });
      const utf16 = await run(files.readFilePreview(at("utf16.txt")));
      expect(utf16).toMatchObject({
        contents: UTF16_TEXT,
        textFormat: { encoding: "utf-16le", bom: false, lineEnding: "crlf" },
      });
      const binary = await run(files.readFilePreview(at("image.dat")));
      expect(binary).toMatchObject({ contents: "", edit: { reason: "binary" } });

      await record({
        kind: "e4b-full-read-direct-ssh",
        bytes: big.length,
        readMs: Math.round(readMs),
        concurrentListMs: Math.round(listMs),
        rssDeltaMiB: megabytes(after.rss - before.rss),
        heapUsedDeltaMiB: megabytes(after.heapUsed - before.heapUsed),
        arrayBuffersDeltaMiB: megabytes(after.arrayBuffers - before.arrayBuffers),
        shiftJis: jp.textFormat?.encoding ?? "none",
        utf16: utf16.textFormat?.encoding ?? "none",
        binary: binary.edit?.reason ?? "none",
      });
    });
  },
);
