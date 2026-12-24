import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { Effect, FileSystem, Path } from "effect";

import { sweepStaleWorkspaces } from "./ProjectionPipeline.baseline.workspace.files.ts";

const withDirectory = <A, E, R>(use: (directory: string) => Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    Effect.sync(() => mkdtempSync(join(tmpdir(), "bigbud-sweep-"))),
    use,
    (directory) => Effect.sync(() => rmSync(directory, { recursive: true, force: true })),
  ).pipe(Effect.provide(NodeServices.layer));

it.effect("removes other candidates' files only", () =>
  withDirectory((directory) =>
    Effect.gen(function* () {
      const write = (name: string) => writeFileSync(join(directory, name), "x");
      const stale = ["7.sqlite", "7.sqlite-wal", "7.sqlite-shm", "8.sqlite-journal"];
      const kept = ["9.sqlite", "9.sqlite-wal", "notes.sqlite", "7.sqlite.bak", "x7.sqlite"];
      for (const name of [...stale, ...kept]) write(name);
      mkdirSync(join(directory, "5.sqlite"));
      symlinkSync(join(directory, "notes.sqlite"), join(directory, "6.sqlite"));
      yield* sweepStaleWorkspaces({
        fs: yield* FileSystem.FileSystem,
        path: yield* Path.Path,
        workspaceDirectory: directory,
        candidateId: 9,
      });
      assert.deepEqual(
        readdirSync(directory).toSorted(),
        [...kept, "5.sqlite", "6.sqlite"].toSorted(),
      );
    }),
  ),
);

it.effect("tolerates a failed removal and a missing directory", () =>
  withDirectory((directory) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      writeFileSync(join(directory, "1.sqlite"), "x");
      writeFileSync(join(directory, "2.sqlite"), "x");
      const failing: FileSystem.FileSystem = {
        ...fs,
        remove: (target, options) =>
          target.endsWith("1.sqlite") ? Effect.die(new Error("busy")) : fs.remove(target, options),
      };
      const sweep = (workspaceDirectory: string) =>
        sweepStaleWorkspaces({ fs: failing, path, workspaceDirectory, candidateId: 3 });
      yield* sweep(directory);
      assert.isTrue(existsSync(join(directory, "1.sqlite")));
      assert.isFalse(existsSync(join(directory, "2.sqlite")));
      yield* sweep(join(directory, "missing"));
    }),
  ),
);
