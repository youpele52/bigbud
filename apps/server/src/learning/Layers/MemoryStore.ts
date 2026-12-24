import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { Effect, FileSystem, Layer, Path } from "effect";
import * as Semaphore from "effect/Semaphore";

import { ServerConfig } from "../../startup/config.ts";
import {
  MemoryConflictError,
  MemoryStore,
  MemoryStoreError,
  type MemoryStoreShape,
} from "../Services/MemoryStore.ts";

const memoryFileName = (scope: "user" | "global" | "project") =>
  scope === "user" ? "USER.md" : "MEMORY.md";

export function resolveProjectMemoryDirectoryPath(input: {
  readonly path: Path.Path;
  readonly stateDir: string;
  readonly projectId: string;
}): string | null {
  if (
    input.projectId.length === 0 ||
    input.projectId === "." ||
    input.projectId === ".." ||
    input.projectId.includes("/") ||
    input.projectId.includes("\\")
  ) {
    return null;
  }
  return input.path.join(input.stateDir, "memory", "projects", input.projectId);
}

export function resolveMemoryDocumentPath(input: {
  readonly path: Path.Path;
  readonly stateDir: string;
  readonly scope: "user" | "global" | "project";
  readonly projectId: string | null;
}): string | null {
  if (input.scope === "project") {
    if (!input.projectId) return null;
    const projectDirectory = resolveProjectMemoryDirectoryPath({
      path: input.path,
      stateDir: input.stateDir,
      projectId: input.projectId,
    });
    return projectDirectory ? input.path.join(projectDirectory, memoryFileName(input.scope)) : null;
  }
  return input.path.join(input.stateDir, "memory", input.scope, memoryFileName(input.scope));
}

// Only the qualified Darwin broker requests this strict path. Optional absence is
// distinct from unreadable, malformed, redirected or oversized project guidance.
async function readGuidance(stateDir: string, relative: string) {
  if (process.platform !== "darwin") throw new Error("Unqualified policy owner");
  const root = await realpath(stateDir);
  const noFollowAny = 0x20000000; // Darwin O_NOFOLLOW_ANY, including ancestor components
  const file = await open(
    `${root}/${relative}`,
    constants.O_RDONLY | constants.O_NONBLOCK | noFollowAny,
  ).catch((cause: NodeJS.ErrnoException) => {
    if (cause.code === "ENOENT") return null;
    throw cause;
  });
  if (!file) return { content: "", updatedAt: new Date(0).toISOString() };
  try {
    const before = await file.stat();
    if (!before.isFile() || before.nlink !== 1 || before.size > 48000)
      throw new Error("Invalid project guidance");
    const bytes = Buffer.alloc(before.size + 1);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    const after = await file.stat();
    if (
      bytesRead !== before.size ||
      after.size !== before.size ||
      after.ctimeMs !== before.ctimeMs ||
      after.nlink !== 1
    )
      throw new Error("Unstable project guidance");
    return {
      content: new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, bytesRead)),
      updatedAt: after.mtime.toISOString(),
    };
  } finally {
    await file.close();
  }
}

const makeMemoryStore = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig;
  // Serialize compare-and-rename across learning jobs and manual memory updates.
  const writes = yield* Semaphore.make(1);

  const resolvePath = (scope: "user" | "global" | "project", projectId: string | null) =>
    resolveMemoryDocumentPath({ path, stateDir: config.stateDir, scope, projectId });

  const read: MemoryStoreShape["read"] = Effect.fn("MemoryStore.read")(function* (input) {
    const documentPath = resolvePath(input.scope, input.projectId);
    if (!documentPath) {
      return yield* new MemoryStoreError({ operation: "read.projectScopeRequiresProjectId" });
    }
    if (input.requireReadable) {
      if (input.scope !== "project")
        return yield* new MemoryStoreError({ operation: "read.expectedProject" });
      const document = yield* Effect.tryPromise({
        try: () => readGuidance(config.stateDir, path.relative(config.stateDir, documentPath)),
        catch: () => new MemoryStoreError({ operation: "read.projectGuidance" }),
      });
      return { scope: input.scope, projectId: input.projectId, ...document };
    }
    const content = yield* fs.readFileString(documentPath).pipe(Effect.orElseSucceed(() => ""));
    const stat = yield* fs.stat(documentPath).pipe(Effect.orElseSucceed(() => null));
    return {
      scope: input.scope,
      projectId: input.projectId,
      content,
      updatedAt: stat?.mtime instanceof Date ? stat.mtime.toISOString() : new Date(0).toISOString(),
    };
  });

  const write: MemoryStoreShape["write"] = Effect.fn("MemoryStore.write")(function* (input) {
    const documentPath = resolvePath(input.scope, input.projectId);
    if (!documentPath) {
      return yield* new MemoryStoreError({ operation: "write.projectScopeRequiresProjectId" });
    }
    const current = yield* fs.readFileString(documentPath).pipe(Effect.orElseSucceed(() => ""));
    if (input.expectedContent !== undefined && current !== input.expectedContent) {
      return yield* new MemoryConflictError({ scope: input.scope, projectId: input.projectId });
    }
    yield* fs
      .makeDirectory(path.dirname(documentPath), { recursive: true })
      .pipe(
        Effect.mapError(
          (cause) => new MemoryStoreError({ operation: "write.makeDirectory", cause }),
        ),
      );
    const temporaryPath = `${documentPath}.${crypto.randomUUID()}.tmp`;
    yield* fs
      .writeFileString(temporaryPath, input.content)
      .pipe(
        Effect.mapError(
          (cause) => new MemoryStoreError({ operation: "write.writeTemporary", cause }),
        ),
      );
    yield* fs
      .rename(temporaryPath, documentPath)
      .pipe(
        Effect.mapError(
          (cause) => new MemoryStoreError({ operation: "write.renameTemporary", cause }),
        ),
      );
    return yield* read({ scope: input.scope, projectId: input.projectId });
  });

  return { read, write: (input) => writes.withPermits(1)(write(input)) } satisfies MemoryStoreShape;
});

export const MemoryStoreLive = Layer.effect(MemoryStore, makeMemoryStore);
