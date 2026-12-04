import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { expect, vi } from "vitest";

import { runMigrations } from "../persistence/Migrations.ts";
import * as NodeSqliteClient from "../persistence/NodeSqliteClient.ts";
import {
  clearDirectSshUploadCheckpoint,
  clearTransferDirectSshUploadCheckpoints,
  listDirectSshUploadCheckpoints,
  loadDirectSshUploadCheckpoint,
  saveDirectSshUploadCheckpoint,
} from "./transferJournal.directSshUpload.ts";
import { makeUploadOwner } from "./directSsh/directSsh.test-helpers.ts";
import { removeDirectSshUploadStages } from "./directSsh/upload.recovery.ts";
import { uploadDirectSshFile } from "./directSsh/upload.ts";

import { isFatal } from "./transferManager.scheduler.helpers.ts";

const TestLayer = NodeSqliteClient.layerMemory();
const transferId = "1".repeat(32);
const updatedAt = "2026-12-01T00:00:00.000Z";

it.effect("persists and clears a Direct SSH upload checkpoint", () =>
  Effect.gen(function* () {
    yield* runMigrations({ toMigrationInclusive: 190 });
    const sql = yield* SqlClient.SqlClient;
    const checkpoint = {
      entryIndex: 2,
      stagePath: ".bigbud-xfer-0123456789abcdef0123456789abcdef",
      uploadId: "abcdef0123456789abcdef0123456789",
      sourceSize: 1234,
      sourceSha256: "a".repeat(64),
      phase: "uploading" as const,
    };
    const rejected = yield* Effect.flip(
      saveDirectSshUploadCheckpoint(sql, transferId, { ...checkpoint, uploadId: "" }, updatedAt),
    );
    expect(isFatal(rejected)).toBe(true);
    expect(isFatal(new Error("owner disconnected"))).toBe(false);
    yield* saveDirectSshUploadCheckpoint(sql, transferId, checkpoint, updatedAt);
    assert.deepStrictEqual(
      yield* loadDirectSshUploadCheckpoint(sql, transferId, checkpoint.entryIndex),
      checkpoint,
    );
    yield* clearDirectSshUploadCheckpoint(sql, transferId, checkpoint.entryIndex);
    assert.strictEqual(
      yield* loadDirectSshUploadCheckpoint(sql, transferId, checkpoint.entryIndex),
      undefined,
    );
  }).pipe(Effect.provide(TestLayer)),
);

it.effect("round-trips an owner-less claiming stage and resumes with the assigned owner ID", () =>
  Effect.gen(function* () {
    yield* runMigrations({ toMigrationInclusive: 190 });
    const sql = yield* SqlClient.SqlClient;
    const runSqlEffect = Effect.runPromiseWith(yield* Effect.services());
    yield* Effect.promise(async () => {
      const bytes = Uint8Array.from({ length: 120_000 }, (_, index) => index % 251);
      const mock = makeUploadOwner(bytes);
      let claimed = false;
      let failInitialBegin = true;
      const workspacePatch = vi.fn(
        async (input: Parameters<typeof mock.owner.workspacePatch>[0]) => {
          if (input.step === "begin" && failInitialBegin) {
            failInitialBegin = false;
            throw new Error("owner connection dropped before begin");
          }
          return mock.owner.workspacePatch(input);
        },
      );
      const owner = {
        ...mock.owner,
        createSshOwnerWorkspaceFile: vi.fn(async () => {
          if (claimed) return "alreadyExists" as const;
          claimed = true;
          return "created" as const;
        }),
        workspaceEntryInfo: vi.fn(async () => ({ kind: "file" as const, size: 0 })),
        workspacePatch,
      };
      const withSql = <A, E>(effect: Effect.Effect<A, E>) => runSqlEffect(effect);
      const save = (checkpoint: Parameters<typeof saveDirectSshUploadCheckpoint>[2]) =>
        withSql(saveDirectSshUploadCheckpoint(sql, transferId, checkpoint, updatedAt));
      const load = (entryIndex: number) =>
        withSql(loadDirectSshUploadCheckpoint(sql, transferId, entryIndex));
      const list = () => withSql(listDirectSshUploadCheckpoints(sql, transferId));
      const clear = (entryIndex: number) =>
        withSql(clearDirectSshUploadCheckpoint(sql, transferId, entryIndex));
      const input = {
        executionTargetId: "target",
        workspaceRoot: "/workspace",
        relativePath: "file.bin",
      };
      const source = {
        sizeBytes: bytes.byteLength,
        openChunks: async function* () {
          for (let offset = 0; offset < bytes.byteLength; offset += 48 * 1024) {
            yield bytes.subarray(offset, Math.min(offset + 48 * 1024, bytes.byteLength));
          }
        },
      };

      await expect(
        uploadDirectSshFile(owner as never, input, source, undefined, undefined, {
          save: async (checkpoint) => save({ ...checkpoint, entryIndex: 0 }),
          clear: () => clear(0),
        }),
      ).rejects.toThrow("owner connection dropped before begin");

      const claiming = await load(0);
      expect(claiming).toMatchObject({ phase: "claiming", uploadId: "" });
      expect(await list()).toEqual([claiming]);
      expect(mock.requests).toHaveLength(0);

      const paused = new AbortController();
      await expect(
        uploadDirectSshFile(
          owner as never,
          input,
          source,
          paused.signal,
          () => paused.abort(new Error("Transfer paused by reconnect.")),
          {
            checkpoint: claiming!,
            save: async (checkpoint) => save({ ...checkpoint, entryIndex: 0 }),
            clear: () => clear(0),
          },
        ),
      ).rejects.toThrow("Transfer paused by reconnect.");
      const uploading = await load(0);
      expect(uploading).toMatchObject({
        phase: "uploading",
        uploadId: "0102030405060708090a0b0c0d0e0f10",
      });

      await uploadDirectSshFile(owner as never, input, source, undefined, undefined, {
        checkpoint: uploading!,
        save: async (checkpoint) => save({ ...checkpoint, entryIndex: 0 }),
        clear: () => clear(0),
      });
      expect(
        workspacePatch.mock.calls
          .filter(([request]) => request.step === "begin")
          .map(([request]) => request.uploadId && Buffer.from(request.uploadId).toString("hex")),
      ).toEqual([undefined, undefined, "0102030405060708090a0b0c0d0e0f10"]);
      expect(
        Buffer.concat(
          mock.requests.filter((r) => r.step === "part").map((r) => Buffer.from(r.data!)),
        ),
      ).toEqual(Buffer.from(bytes));
      expect(mock.renameWorkspaceEntry).toHaveBeenCalled();
      expect(await load(0)).toBeUndefined();

      const cancellationCheckpoint = {
        ...claiming!,
        stagePath: ".bigbud-xfer-fedcba9876543210fedcba9876543210",
      };
      await save(cancellationCheckpoint);
      await removeDirectSshUploadStages(owner as never, "target", "/workspace", [
        cancellationCheckpoint,
      ]);
      expect(mock.steps).not.toContain("abort");
      expect(mock.deleteSshOwnerWorkspaceEntry).not.toHaveBeenCalledWith({
        executionTargetId: "target",
        workspaceRoot: "/workspace",
        relativePath: cancellationCheckpoint.stagePath,
        expectedDirectory: false,
        transferStage: true,
      });
      await withSql(clearTransferDirectSshUploadCheckpoints(sql, transferId));
      expect(await list()).toEqual([]);
    });
  }).pipe(Effect.provide(TestLayer)),
);
