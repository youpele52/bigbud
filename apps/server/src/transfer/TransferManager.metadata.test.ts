import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { runMigrations } from "../persistence/Migrations.ts";
import * as NodeSqliteClient from "../persistence/NodeSqliteClient.ts";
import { TransferManager } from "./TransferManager.ts";
import { TransferManagerLive } from "./Layers/TransferManagerLive.ts";
import { makeResolvedTransferSpec } from "./transferResolvedSpec.ts";

const TestLayer = TransferManagerLive.pipe(Layer.provideMerge(NodeSqliteClient.layerMemory()));

it.effect("exposes path-free route kind on created and listed snapshots", () =>
  Effect.gen(function* () {
    yield* runMigrations({ toMigrationInclusive: 193 });
    const manager = yield* TransferManager;
    const created = yield* manager.create(
      makeResolvedTransferSpec({
        transferId: "32".repeat(16),
        direction: "upload",
        kind: "directSsh",
        sources: [{ kind: "local", paths: ["/private/source/file"] }],
        destination: {
          kind: "workspace",
          executionTargetId: "target-1",
          workspaceRoot: "/private/workspace",
          relativePaths: ["file"],
        },
        placement: "tree",
      }),
    );
    assert.strictEqual(created.kind, "directSsh");
    assert.strictEqual(created.executionTargetId, "target-1");
    assert(!JSON.stringify(created).includes("/private"));
    const listed = (yield* manager.list())[0];
    assert.strictEqual(listed?.kind, "directSsh");
    assert(!JSON.stringify(listed).includes("/private"));
  }).pipe(Effect.provide(TestLayer)),
);
