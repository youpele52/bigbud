import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProjectId } from "@bigbud/contracts";
import { assert, it } from "@effect/vitest";
import { Effect, Layer } from "effect";

import { ServerConfig } from "../../startup/config.ts";
import { MemoryStore } from "../Services/MemoryStore.ts";
import { MemoryStoreLive } from "./MemoryStore.ts";

const layer = MemoryStoreLive.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "bigbud-memory-" })),
  Layer.provideMerge(NodeServices.layer),
);

it.layer(layer)("MemoryStore", (it) => {
  it.effect("writes user and project documents in separate scopes", () =>
    Effect.gen(function* () {
      const store = yield* MemoryStore;
      const projectId = ProjectId.make("project-memory-test");

      yield* store.write({ scope: "user", projectId: null, content: "User preference\n" });
      yield* store.write({ scope: "project", projectId, content: "Project fact\n" });

      const user = yield* store.read({ scope: "user", projectId: null });
      const project = yield* store.read({ scope: "project", projectId });
      assert.equal(user.content, "User preference\n");
      assert.equal(project.content, "Project fact\n");
    }),
  );

  if (process.platform === "darwin")
    it.effect("distinguishes absent project guidance from oversized or redirected policy", () =>
      Effect.gen(function* () {
        const store = yield* MemoryStore;
        const input = { scope: "project" as const, projectId: ProjectId.make("strict-policy") };
        const read = store.read({ ...input, requireReadable: true });
        assert.equal((yield* read).content, "");
        yield* store.write({ ...input, content: "Project rules" });
        assert.equal((yield* read).content, "Project rules");
        yield* store.write({ ...input, content: "x".repeat(48001) });
        assert.equal((yield* Effect.flip(read))._tag, "MemoryStoreError");
        const config = yield* ServerConfig;
        yield* Effect.promise(async () => {
          const { symlink } = await import("node:fs/promises");
          const { join } = await import("node:path");
          const directory = join(config.stateDir, "memory", "projects");
          await symlink("strict-policy", join(directory, "redirected-policy"));
        });
        yield* store.write({ ...input, content: "Private" });
        assert.equal(
          (yield* Effect.flip(
            store.read({
              ...input,
              projectId: ProjectId.make("redirected-policy"),
              requireReadable: true,
            }),
          ))._tag,
          "MemoryStoreError",
        );
      }),
    );
  it.effect("rejects a stale compare-before-write", () =>
    Effect.gen(function* () {
      const store = yield* MemoryStore;
      yield* store.write({ scope: "global", projectId: null, content: "Current\n" });
      const error = yield* Effect.flip(
        store.write({
          scope: "global",
          projectId: null,
          content: "Replacement\n",
          expectedContent: "Stale\n",
        }),
      );
      assert.equal(error._tag, "MemoryConflictError");
    }),
  );
  it.effect("allows only one concurrent replacement of the same memory baseline", () =>
    Effect.gen(function* () {
      const store = yield* MemoryStore;
      yield* store.write({ scope: "global", projectId: null, content: "baseline\n" });
      const results = yield* Effect.forEach(
        ["first\n", "second\n"],
        (content) =>
          store
            .write({ scope: "global", projectId: null, content, expectedContent: "baseline\n" })
            .pipe(Effect.result),
        { concurrency: 2 },
      );
      assert.strictEqual(results.filter((result) => result._tag === "Success").length, 1);
      assert.strictEqual(results.filter((result) => result._tag === "Failure").length, 1);
    }),
  );
});
