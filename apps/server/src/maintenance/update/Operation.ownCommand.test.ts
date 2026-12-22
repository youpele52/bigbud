import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { vi } from "vitest";
import { layerMemory } from "../../persistence/NodeSqliteClient.ts";
import { checkExternal, installationFingerprint } from "../external.ts";
import { codexRow, proof, setupOperation } from "../maintenance.fixture.ts";
import { repairStore } from "../repairThread/RepairThread.store.ts";
import { cancelOperation, startOperation } from "./Operation.ts";
import { operationStore } from "./Operation.store.ts";
import { succeed } from "./Operation.outcome.ts";
import type { Turn } from "./Operation.steps.ts";

vi.mock("node:fs/promises", async (original) => ({
  ...(await original<typeof import("node:fs/promises")>()),
  realpath: async (path: string) => path,
}));

/** One update that runs the user's own command for `tool`. */
const setup = Effect.fn("setup")(function* (tool: string, manual: boolean) {
  const fake = yield* setupOperation(manual);
  const identified = proof({ installer: "user_command" });
  fake.worker.state.identified = identified;
  const { path } = (yield* fake.current).plan;
  const evidence = installationFingerprint(tool, path, identified);
  yield* fake.sql`UPDATE maintenance_operations SET tool=${tool},
    plan=json_set(plan,'$.proof.installer','user_command','$.evidence',${evidence})`;
  yield* fake.sql`DELETE FROM maintenance_installations`;
  const lastRun = Effect.map(fake.owner.policy.read, ({ items }) => items.get(tool)?.checked);
  return { ...fake, lastRun };
});

it.effect("may restart OpenCode's shared service, because saving the command approved it", () =>
  Effect.gen(function* () {
    const { until, worker } = yield* setup("opencodeV2", false);
    worker.answers.preview = {
      result: {
        changes: [{ name: "opencode", from: "1.0.0", to: "2.0.0", kind: "requested" }],
        services: ["OpenCode"],
        services_shared: true,
        digest: "list",
        keeps_old_copy: false,
      },
    };
    yield* until("waiting_for_tool");
  }).pipe(Effect.provide(layerMemory())),
);

it.effect("does not count an update that was cancelled before the command ran", () =>
  Effect.gen(function* () {
    const { until, owner, current, lastRun } = yield* setup("codex", true);
    const { id } = yield* current;
    yield* Effect.promise(() => cancelOperation(owner, id));
    yield* until("cancelled");
    assert.isNull((yield* lastRun) ?? null);
  }).pipe(Effect.provide(layerMemory())),
);

it.effect("tells the user about a service that still runs the old version", () =>
  Effect.gen(function* () {
    const { owner, current } = yield* setup("cliProxy", false);
    const turn = { owner, operation: yield* current } as Turn;
    const version = turn.operation.plan.installed ?? "";
    yield* Effect.promise(() => succeed(turn, version, "Restart CLIProxyAPI."));
    const [notice] = (yield* owner.events.snapshot()).history;
    assert.equal(notice?.description, "Restart CLIProxyAPI.");
  }).pipe(Effect.provide(layerMemory())),
);

it.effect("pauses automatic runs while a problem is open, until Update now confirms the fix", () =>
  Effect.gen(function* () {
    const { until, owner, worker, sql } = yield* setup("codex", true);
    worker.answers.verify = { failure: { code: "version_unhealthy" } };
    yield* until("failed");
    assert.lengthOf(yield* repairStore(sql).open, 1);
    const row = codexRow();
    yield* Effect.promise(() => checkExternal(owner, row, true));
    const start = (manual: boolean) => Effect.promise(() => startOperation(owner, row, manual));
    yield* start(false);
    assert.isEmpty(yield* operationStore(sql).active);
    // Only running the command again can show that it works now.
    worker.answers.verify = {
      result: { version: "2.0.0", newer_than_approved: false, proof: proof() },
    };
    yield* start(true);
    yield* until("done");
    assert.isEmpty(yield* repairStore(sql).open);
    yield* start(false);
    assert.lengthOf(yield* operationStore(sql).active, 1);
  }).pipe(Effect.provide(layerMemory())),
);

it.effect("opens no problem when nobody saw how the command ended", () =>
  Effect.gen(function* () {
    const { until, owner, worker, sql } = yield* setup("codex", true);
    worker.answers.install = { state: "unknown" };
    worker.answers.verify = { failure: { code: "outcome_unknown" } };
    yield* until("failed");
    assert.isEmpty(yield* repairStore(sql).open);
    const [notice] = (yield* owner.events.snapshot()).history;
    assert.equal(notice?.type, "warning");
    assert.include(notice?.description ?? "", "Update now");
  }).pipe(Effect.provide(layerMemory())),
);

it.effect("keeps the output of a command that failed while bigbud was closed", () =>
  Effect.gen(function* () {
    const { until, current, worker, sql } = yield* setup("codex", true);
    worker.answers.install = { state: "unknown" };
    worker.answers.verify = { failure: { code: "version_unchanged", output: "no space" } };
    yield* until("failed");
    const { failure } = yield* current;
    assert.deepInclude(failure, { output: "no space", stage: "install" });
    assert.lengthOf(yield* repairStore(sql).open, 1);
  }).pipe(Effect.provide(layerMemory())),
);
