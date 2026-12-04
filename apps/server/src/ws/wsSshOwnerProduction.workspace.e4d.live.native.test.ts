import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { bytesToBase64, diffBytes } from "@bigbud/shared/filePatch";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { expect, it } from "vitest";

import { initializeProductionSshGuardedWriteJournal } from "../persistence/Layers/SshOwnerGuardedWriteJournal.ts";
import { withProductionV2Owner } from "../provider/Layers/OpencodeV2/ServerManager.sshOwner.production.native.fixture.ts";
import { enabled, record, startPrivateSshd } from "../ssh/sshOwnerConnectionStates.live.fixture.ts";
import { storageScope } from "../ssh/sshOwnerPickerProof.integration.testUtils.ts";
import type { SshOwnerProductionRegistration } from "../ssh/sshOwnerProductionRegistry.ts";
import { unsupportedWorkspaceMutations } from "../workspace-runtime/Services/WorkspaceMutations.ts";
import type { WorkspaceRuntimeShape } from "../workspace-runtime/Services/WorkspaceRuntime.ts";
import { WorkspacePathsLive } from "../workspace/Layers/WorkspacePaths.ts";
import { bindPreviewParts, takePreviewPart } from "../workspace/WorkspaceFilePreview.parts.ts";
import { withWsSshOwnerProductionWorkspace } from "./wsSshOwnerProduction.workspace.ts";

/**
 * E4d live run on the loopback harness (its own sshd, keys and known_hosts; never `~/.ssh`):
 * the production owner's stat step moves with the file (the "changed on disk" hint), "Reopen
 * with encoding…" decodes strictly, a path addressed by its listing escape is read by its bytes
 * (read only), and a 150 MiB file (over the old 128 MiB single-reply limit) opens whole in
 * parts and saves a one-line edit as a patch.
 */
const MiB = 1024 * 1024;
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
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

function bigText(size: number) {
  const line = Buffer.from("The quick brown fox jumps over the lazy dog 0123456789.\n");
  const bytes = Buffer.alloc(size);
  for (let offset = 0; offset < size; offset += line.length) line.copy(bytes, offset);
  return bytes;
}

it.skipIf(!enabled)(
  "polls, reopens with an encoding, reads by bytes and opens 150 MiB in parts over real SSH",
  { timeout: 600_000 },
  async () => {
    const sshd = await startPrivateSshd(`${process.env.BIGBUD_TEST_SSH_OWNER_LIVE_DIR!}-e4d`);
    const state = await mkdtemp(path.join(tmpdir(), "bb-e4d-journal-"));
    try {
      await storageScope(path.join(state, "state.sqlite"), (sql) =>
        Effect.gen(function* () {
          const journal = yield* initializeProductionSshGuardedWriteJournal(sql);
          yield* Effect.promise(() =>
            withProductionV2Owner(sshd.target, 1, async ({ handle, targets }) => {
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
                  { read: () => registration, journal },
                )!.workspaceRuntime.pipe(Effect.provide(pathsLayer)),
              ).files;
              const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);
              const at = (relativePath: string, extra: Record<string, unknown> = {}) => ({
                executionTargetId: descriptor.targetId,
                cwd,
                relativePath,
                ...extra,
              });

              // The "changed on disk" hint: the stat step moves with the file.
              await writeFile(path.join(cwd, "watched.txt"), "first\n");
              const statStarted = performance.now();
              const first = await run(files.statFile!(at("watched.txt")));
              const statMs = performance.now() - statStarted;
              expect(first).toMatchObject({ version: expect.any(String), sizeBytes: 6 });
              await new Promise((resolve) => setTimeout(resolve, 1_100));
              await writeFile(path.join(cwd, "watched.txt"), "second\n");
              const second = await run(files.statFile!(at("watched.txt")));
              expect(second.version).not.toBe(first.version);
              await unlink(path.join(cwd, "watched.txt"));
              expect(await run(files.statFile!(at("watched.txt")))).toEqual({});

              // "Reopen with encoding…": Windows-1251 is never guessed.
              const cyrillic = Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2, 0x0a]);
              await writeFile(path.join(cwd, "ru.txt"), cyrillic);
              const unknown = await run(files.readFilePreview(at("ru.txt", { delivery: "parts" })));
              expect(unknown.edit).toMatchObject({ reason: "encodingUnknown" });
              const reopened = await run(
                files.readFilePreview(
                  at("ru.txt", { delivery: "parts", encoding: "windows-1251" }),
                ),
              );
              expect(reopened).toMatchObject({
                contents: "Привет\n",
                sha256: sha(cyrillic),
                edit: { mode: "readOnly", reason: "encodingNotSaveable" },
              });

              // A path addressed by its listing escape is read by its bytes, read only.
              await writeFile(path.join(cwd, "by bytes é $(x).txt"), "raw path\n");
              const byBytes = await run(
                files.readFilePreview(at("by bytes é $(x).txt", { nameEscaped: true })),
              );
              expect(byBytes).toMatchObject({
                contents: "raw path\n",
                edit: { mode: "readOnly", reason: "nameNotUtf8" },
              });

              // 150 MiB opens whole in parts, then a one-line edit saves as a patch.
              const big = bigText(150 * MiB);
              await writeFile(path.join(cwd, "big.log"), big);
              const readStarted = performance.now();
              const preview = await run(
                files.readFilePreview(at("big.log", { delivery: "parts" })),
              );
              const readMs = performance.now() - readStarted;
              expect(preview).toMatchObject({ contents: "", truncated: false, sha256: sha(big) });
              expect(preview.edit).toMatchObject({ mode: "guarded", patch: true });
              const parts = preview.textParts!;
              bindPreviewParts(parts.handle, "live");
              let chars = 0;
              for (let index = 0; index < parts.count; index += 1) {
                const answer = takePreviewPart(parts.handle, index, "live");
                if (answer.kind !== "text") throw new Error(`part ${index} is gone`);
                chars += answer.text.length;
              }
              expect(chars).toBe(big.length);
              const result = Buffer.concat([
                big.subarray(0, 75 * MiB),
                Buffer.from("EDITED LINE\n"),
                big.subarray(75 * MiB),
              ]);
              const patch = diffBytes(big, result);
              const saveStarted = performance.now();
              await expect(
                run(
                  files.writeFile({
                    ...at("big.log"),
                    contents: "",
                    operationId: randomUUID(),
                    expectedSha256: sha(big),
                    patch: {
                      baseSize: patch.baseSize,
                      resultSha256: sha(result),
                      resultSize: patch.resultSize,
                      edits: patch.edits,
                      inserted: bytesToBase64(patch.inserted),
                    },
                  }),
                ),
              ).resolves.toMatchObject({ resultSha256: sha(result) });
              const saveMs = performance.now() - saveStarted;
              expect(sha(await readFile(path.join(cwd, "big.log")))).toBe(sha(result));
              await record({
                kind: "e4d-direct-ssh",
                statMs: Math.round(statMs),
                readMs150MiB: Math.round(readMs),
                parts: parts.count,
                saveMs: Math.round(saveMs),
              });
            }),
          );
        }),
      );
    } finally {
      await rm(state, { recursive: true, force: true });
    }
  },
);
