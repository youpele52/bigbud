import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { bytesToBase64, diffBytes } from "@bigbud/shared/filePatch";
import { encodeText } from "@bigbud/shared/textEncoding";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { expect, it } from "vitest";

import { initializeProductionSshGuardedWriteJournal } from "../persistence/Layers/SshOwnerGuardedWriteJournal.ts";
import { withProductionV2Owner } from "../provider/Layers/OpencodeV2/ServerManager.sshOwner.production.native.fixture.ts";
import {
  dropNetwork,
  enabled,
  record,
  startPrivateSshd,
} from "../ssh/sshOwnerConnectionStates.live.fixture.ts";
import { storageScope } from "../ssh/sshOwnerPickerProof.integration.testUtils.ts";
import type { SshOwnerProductionRegistration } from "../ssh/sshOwnerProductionRegistry.ts";
import { unsupportedWorkspaceMutations } from "../workspace-runtime/Services/WorkspaceMutations.ts";
import type { WorkspaceRuntimeShape } from "../workspace-runtime/Services/WorkspaceRuntime.ts";
import { WorkspacePathsLive } from "../workspace/Layers/WorkspacePaths.ts";
import { withWsSshOwnerProductionWorkspace } from "./wsSshOwnerProduction.workspace.ts";

/**
 * E4c live run on the loopback harness (`sshOwnerConnectionStates.live.fixture.ts`: its own
 * sshd, keys and known_hosts; never `~/.ssh`): a real production owner saves patches through
 * real OpenSSH and the fixed host recipe. A 50 MiB file with a one-line edit, a conflict, an
 * upload that resumes after the network drops mid-way, Shift_JIS and UTF-16 round trips, and a
 * character Shift_JIS can't hold saved as UTF-8. Disposable data only.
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
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

function bigText(size: number) {
  const line = Buffer.from("The quick brown fox jumps over the lazy dog 0123456789.\n");
  const bytes = Buffer.alloc(size);
  for (let offset = 0; offset < size; offset += line.length) line.copy(bytes, offset);
  return bytes;
}

it.skipIf(!enabled)(
  "saves patches over real SSH: 50 MiB, conflict, resume, encodings",
  { timeout: 600_000 },
  async () => {
    const sshd = await startPrivateSshd(`${process.env.BIGBUD_TEST_SSH_OWNER_LIVE_DIR!}-e4c`);
    const state = await mkdtemp(path.join(tmpdir(), "bb-e4c-journal-"));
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
              // Every patch step is recorded; one part can take the network down under it.
              const steps: Array<{ step: string; offset?: number }> = [];
              let dropAfterParts: number | undefined;
              const watched = new Proxy(handle, {
                get(owner, key, receiver) {
                  if (key !== "target") return Reflect.get(owner, key, receiver);
                  return (...args: Parameters<typeof handle.target>) => {
                    const client = owner.target(...args);
                    return new Proxy(client, {
                      get(inner, name, innerReceiver) {
                        if (name !== "workspacePatch")
                          return Reflect.get(inner, name, innerReceiver);
                        return async (input: Parameters<typeof client.workspacePatch>[0]) => {
                          steps.push({
                            step: input.step,
                            ...(input.offset === undefined ? {} : { offset: input.offset }),
                          });
                          const parts = steps.filter((entry) => entry.step === "part").length;
                          if (
                            input.step === "part" &&
                            dropAfterParts !== undefined &&
                            parts > dropAfterParts
                          ) {
                            dropAfterParts = undefined;
                            dropNetwork(sshd.configPath);
                            setTimeout(() => sshd.start(), 1_500);
                          }
                          return inner.workspacePatch(input);
                        };
                      },
                    });
                  };
                },
              });
              const registration = {
                handle: watched,
                descriptorFor: async () => descriptor,
              } as unknown as SshOwnerProductionRegistration;
              const files = Effect.runSync(
                withWsSshOwnerProductionWorkspace(
                  { workspaceRuntime: base, workspaceMutations: unsupportedWorkspaceMutations },
                  { read: () => registration, journal },
                )!.workspaceRuntime.pipe(Effect.provide(pathsLayer)),
              ).files;
              const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);
              const at = (relativePath: string) => ({
                executionTargetId: descriptor.targetId,
                cwd,
                relativePath,
              });
              const save = (relativePath: string, before: Uint8Array, after: Uint8Array) => {
                const patch = diffBytes(before, after);
                return run(
                  files.writeFile({
                    ...at(relativePath),
                    contents: "",
                    operationId: randomUUID(),
                    expectedSha256: sha(before),
                    patch: {
                      baseSize: patch.baseSize,
                      resultSha256: sha(after),
                      resultSize: patch.resultSize,
                      edits: patch.edits,
                      inserted: bytesToBase64(patch.inserted),
                    },
                  }),
                );
              };
              const staged = async () =>
                (await readdir(cwd)).filter((name) => name.startsWith(".bigbud-upload-"));

              // 1. A one-line edit of a 50 MiB file.
              const big = bigText(50 * MiB);
              await writeFile(path.join(cwd, "big.log"), big);
              const preview = await run(files.readFilePreview(at("big.log")));
              expect(preview.edit).toEqual({ mode: "guarded", maxBytes: 256 * MiB, patch: true });
              const edited = Buffer.concat([
                big.subarray(0, 25 * MiB),
                Buffer.from("EDITED LINE\n"),
                big.subarray(25 * MiB),
              ]);
              steps.length = 0;
              const started = performance.now();
              await expect(save("big.log", big, edited)).resolves.toMatchObject({
                resultSha256: sha(edited),
              });
              const saveMs = performance.now() - started;
              expect(sha(await readFile(path.join(cwd, "big.log")))).toBe(sha(edited));
              expect(await staged()).toEqual([]);
              const bigSteps = steps.length;

              // 2. A change made after the read is a conflict naming the host's hash.
              await writeFile(path.join(cwd, "c.txt"), "theirs\n");
              await expect(
                save("c.txt", Buffer.from("base\n"), Buffer.from("mine\n")),
              ).rejects.toMatchObject({
                conflict: true,
              });
              expect(await readFile(path.join(cwd, "c.txt"), "utf8")).toBe("theirs\n");

              // 3. The network drops mid-upload; the save resumes where the host stopped.
              const before = bigText(2 * MiB);
              await writeFile(path.join(cwd, "resume.txt"), before);
              const insert = bigText(3 * MiB);
              const after = Buffer.concat([before.subarray(0, MiB), insert, before.subarray(MiB)]);
              steps.length = 0;
              dropAfterParts = 30;
              const resumeStarted = performance.now();
              await expect(save("resume.txt", before, after)).resolves.toMatchObject({
                resultSha256: sha(after),
              });
              const resumeMs = performance.now() - resumeStarted;
              expect(sha(await readFile(path.join(cwd, "resume.txt")))).toBe(sha(after));
              const begins = steps.filter((entry) => entry.step === "begin").length;
              const parts = steps.filter((entry) => entry.step === "part").length;
              expect(begins).toBeGreaterThanOrEqual(2);
              // Resumed, not restarted: far fewer than two full passes of 48 KiB frames.
              expect(parts).toBeLessThan((2 * insert.length) / (48 * 1024));
              expect(await staged()).toEqual([]);

              // 4. Shift_JIS and UTF-16 stay in their own encodings.
              const jp = Buffer.from([
                0x82, 0xb1, 0x82, 0xf1, 0x82, 0xc9, 0x82, 0xbf, 0x82, 0xcd, 0x0a,
              ]);
              await writeFile(path.join(cwd, "jp.txt"), jp);
              const jpPreview = await run(files.readFilePreview(at("jp.txt")));
              expect(jpPreview).toMatchObject({
                edit: { patch: true },
                textFormat: { encoding: "shift_jis" },
              });
              const jpNext = encodeText("こんにちは、世界\n", jpPreview.textFormat!);
              if (jpNext.kind !== "bytes") throw new Error("not encodable");
              await save("jp.txt", jp, jpNext.bytes);
              expect(await run(files.readFilePreview(at("jp.txt")))).toMatchObject({
                contents: "こんにちは、世界\n",
                textFormat: { encoding: "shift_jis" },
              });
              const u16 = Buffer.from([0xff, 0xfe, ...Buffer.from("hello\r\n", "utf16le")]);
              await writeFile(path.join(cwd, "u16.txt"), u16);
              const u16Preview = await run(files.readFilePreview(at("u16.txt")));
              const u16Next = encodeText("hello, wörld\r\n", u16Preview.textFormat!);
              if (u16Next.kind !== "bytes") throw new Error("not encodable");
              await save("u16.txt", u16, u16Next.bytes);
              expect(await run(files.readFilePreview(at("u16.txt")))).toMatchObject({
                contents: "hello, wörld\r\n",
                textFormat: { encoding: "utf-16le", bom: true },
              });

              // 5. A character Shift_JIS can't hold: saved as UTF-8 only when asked.
              const small = Buffer.from([0x82, 0xb1, 0x0a]);
              await writeFile(path.join(cwd, "emoji.txt"), small);
              const emojiPreview = await run(files.readFilePreview(at("emoji.txt")));
              expect(encodeText("こ😀\n", emojiPreview.textFormat!)).toMatchObject({
                kind: "unrepresentable",
              });
              await save("emoji.txt", small, Buffer.from("こ😀\n"));
              expect(await run(files.readFilePreview(at("emoji.txt")))).toMatchObject({
                contents: "こ😀\n",
                textFormat: { encoding: "utf-8" },
              });

              await record({
                kind: "e4c-patch-direct-ssh",
                bigBytes: big.length,
                bigSaveMs: Math.round(saveMs),
                bigSteps,
                resumeMs: Math.round(resumeMs),
                resumeBegins: begins,
                resumeParts: parts,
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
