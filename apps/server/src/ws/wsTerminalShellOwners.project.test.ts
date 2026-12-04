import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { ProjectId, ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import { expect } from "vitest";

import { fixture, owner } from "../persistence/Layers/DirectShellLaunchOwners.test.helpers";
import { directShellOwnerKey } from "../terminal/Layers/DirectShellLaunch.owner";
import { historyPath } from "../terminal/Layers/Manager.history-io";
import { remoteFixture } from "../terminal/Layers/Manager.shell.remote.test.helpers";
import { makeProjectShellOwnerApi } from "./wsTerminalShellOwners.project";

const projectId = ProjectId.makeUnsafe("remote-project");
const root = ThreadId.makeUnsafe("root-thread");
// The record sits on a nested side chat, not the thread the project cascade names in its failure.
const child = ThreadId.makeUnsafe("child-thread");

it.layer(NodeServices.layer, { excludeTestServices: true })(
  "removing a project held by a legacy direct shell record",
  (it) => {
    it.effect("blocks, lists the record project-wide, and succeeds after an explicit Forget", () =>
      Effect.gen(function* () {
        const db = yield* Effect.promise(fixture);
        const held = { ...owner("held"), ownerKey: directShellOwnerKey(child, "default") };
        const otherProject = { ...owner("elsewhere"), ownerKey: directShellOwnerKey("x", "y") };
        for (const saved of [held, otherProject])
          yield* Effect.promise(() => db.store.reserve(saved));
        const { manager, logsDir } = yield* remoteFixture({ directShellOwners: db.store });
        // Retained pane history is how the journal knows the record belongs to this thread.
        const fs = yield* FileSystem.FileSystem;
        yield* fs.writeFileString(historyPath(logsDir, child, "default"), "old remote output");

        // The deletion cascade's terminal cleanup refuses, keeping history and protection.
        const blocked = yield* manager
          .close({ threadId: child, deleteHistory: true })
          .pipe(Effect.result);
        expect(blocked._tag).toBe("Failure");
        if (blocked._tag === "Failure")
          expect(blocked.failure.message).toContain("Unresolved direct shell ownership");
        expect(yield* manager.retainedHistoryTerminalIds!(child)).toEqual(new Set(["default"]));

        const api = makeProjectShellOwnerApi({
          terminalManager: manager,
          listProjectThreadIds: () => Effect.succeed([root, child]),
        });
        expect(yield* api.projectRetainedShellOwners({ projectId })).toEqual({
          hosts: ["tester@example.test"],
          count: 1,
          legacyCount: 1,
          threadCount: 1,
        });

        expect(yield* api.forgetProjectRetainedShellOwners({ projectId })).toEqual({
          forgotten: 1,
        });
        // Only this project's record is forgotten; another project's stays fenced.
        expect(yield* Effect.promise(() => db.store.get(held.ownerKey))).toBeUndefined();
        expect(yield* Effect.promise(() => db.store.get(otherProject.ownerKey))).toEqual(
          otherProject,
        );

        // The retried removal now cleans up every thread and releases the retained pane.
        yield* manager.close({ threadId: root, deleteHistory: true });
        yield* manager.close({ threadId: child, deleteHistory: true });
        expect(yield* manager.retainedHistoryTerminalIds!(child)).toEqual(new Set());
        expect(yield* fs.exists(historyPath(logsDir, child, "default"))).toBe(false);
        expect(yield* api.projectRetainedShellOwners({ projectId })).toMatchObject({
          count: 0,
          threadCount: 0,
        });
      }),
    );

    it.effect("reports nothing to forget, and refuses Forget on a server without it", () =>
      Effect.gen(function* () {
        const api = makeProjectShellOwnerApi({
          terminalManager: {},
          listProjectThreadIds: () => Effect.succeed([root]),
        });
        expect(yield* api.projectRetainedShellOwners({ projectId })).toEqual({
          hosts: [],
          count: 0,
          legacyCount: 0,
          threadCount: 0,
        });
        const refused = yield* api
          .forgetProjectRetainedShellOwners({ projectId })
          .pipe(Effect.result);
        expect(refused._tag).toBe("Failure");
      }),
    );
  },
);
