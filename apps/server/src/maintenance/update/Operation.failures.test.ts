import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { vi } from "vitest";
import { layerMemory } from "../../persistence/NodeSqliteClient.ts";
import { candidate, proof, setupOperation as setup } from "../maintenance.fixture.ts";
import { repairStore } from "../repairThread/RepairThread.store.ts";
import { approveOperation, cancelOperation } from "./Operation.ts";
import { resumeReconnecting } from "./Operation.service.ts";
import { operationStore } from "./Operation.store.ts";
import { installerBusy } from "./Operation.steps.ts";

vi.mock("node:fs/promises", async (original) => ({
  ...(await original<typeof import("node:fs/promises")>()),
  realpath: async (path: string) => path,
}));

const lost = async () => {
  throw new Error("worker lost");
};

it.effect("cancels without the worker, because nothing was installed", () =>
  Effect.gen(function* () {
    const { until, owner, current, toolUpdates } = yield* setup();
    yield* until("rechecking");
    assert.isTrue(toolUpdates.isHeld("codex"));
    Object.assign(owner, { installer: lost });
    const { id } = yield* current;
    yield* Effect.promise(() => cancelOperation(owner, id));
    yield* until("cancelled");
    assert.isFalse(toolUpdates.isHeld("codex"));
  }).pipe(Effect.provide(layerMemory())),
);

it.effect("never holds chats forever when the worker stays lost", () =>
  Effect.gen(function* () {
    const { until, deliver, owner, worker, toolUpdates, sql, current } = yield* setup();
    worker.answers.install = { state: "running" };
    yield* until("installing");
    yield* deliver;
    Object.assign(owner, { installer: lost });
    for (let n = 1; n < 60; n++) assert.equal(yield* deliver, "deferred");
    assert.isTrue(toolUpdates.isLocked("codex"));
    yield* deliver;
    assert.equal((yield* current).state, "failed");
    assert.isFalse(toolUpdates.isHeld("codex"));
    assert.equal((yield* repairStore(sql).open)[0]?.facts.code, "worker_unavailable");
  }).pipe(Effect.provide(layerMemory())),
);

it.effect("lets chats continue while it is offline or the release source is silent", () =>
  Effect.gen(function* () {
    const { until, deliver, owner, toolUpdates, current } = yield* setup();
    let online = true;
    Object.assign(owner.desktop, { facts: () => ({ online, battery: false, metered: false }) });
    yield* until("waiting_for_tool");
    yield* deliver;
    assert.isTrue(toolUpdates.isHeld("codex"));
    online = false;
    assert.equal(yield* deliver, "deferred");
    assert.isFalse(toolUpdates.isHeld("codex"));
    assert.deepEqual([...(yield* current).waiting], ["an internet connection"]);
    online = true;
    yield* until("done");
  }).pipe(Effect.provide(layerMemory())),
);

it.effect("checks again instead of reporting a slow first start as broken", () =>
  Effect.gen(function* () {
    const { until, worker, sql } = yield* setup();
    worker.answers.verify = { failure: { code: "version_unhealthy" } };
    worker.answers.restore = { failure: { code: "still_works" } };
    yield* until("verifying");
    yield* until("done", "failed", "restoring");
    // Still unhealthy the second time: it fails, and restores only once.
    assert.equal(worker.started.filter((step) => step === "restore").length, 1);
    assert.equal(worker.started.filter((step) => step === "verify").length, 2);
    assert.equal((yield* repairStore(sql).open).length, 1);
  }).pipe(Effect.provide(layerMemory())),
);

it.effect("accepts a newer version than approved only when its source confirms it", () =>
  Effect.gen(function* () {
    const { until, deliver, worker, current } = yield* setup();
    const newer = proof({ observed_version: "2.1.0", evidence_digest: "newer" });
    worker.answers.verify = {
      result: { version: "2.1.0", newer_than_approved: true, proof: newer },
    };
    yield* until("verifying");
    yield* deliver;
    assert.equal(yield* deliver, "deferred");
    worker.state.identified = newer;
    worker.state.offered = null;
    yield* until("done");
    assert.equal((yield* current).version, "2.1.0");
  }).pipe(Effect.provide(layerMemory())),
);

it.effect("asks the user when it can no longer tell whether the tool is idle", () =>
  Effect.gen(function* () {
    const { until, worker, owner, current, toolUpdates } = yield* setup();
    yield* until("waiting_for_tool");
    worker.state.confirmed = false;
    yield* until("needs_approval");
    assert.isFalse(toolUpdates.isHeld("codex"));
    const { id, digest } = yield* current;
    yield* Effect.promise(() => approveOperation(owner, id, digest ?? ""));
    yield* until("done");
  }).pipe(Effect.provide(layerMemory())),
);

it.effect(
  "asks again after an interrupted service restart, and gives a new bigbud its own time",
  () =>
    Effect.gen(function* () {
      const { until, deliver, worker, current, sql, owner } = yield* setup();
      yield* until("installing");
      const { id } = yield* current;
      yield* sql`UPDATE maintenance_operations SET services='["OpenCode"]' WHERE id=${id}`;
      worker.answers.restart_service = { state: "unknown" };
      yield* until("restarting_service");
      yield* deliver;
      assert.equal((yield* current).state, "restarting_service");
      worker.answers.restart_service = { result: { status: "already_current", version: null } };
      yield* until("done");

      yield* sql`UPDATE maintenance_operations SET state='reconnecting',step_started=1`;
      yield* resumeReconnecting(owner, 500);
      assert.equal((yield* current).stepStarted, 500);
    }).pipe(Effect.provide(layerMemory())),
);

it.effect("lets separate vendor updaters run side by side, but not one package manager twice", () =>
  Effect.gen(function* () {
    const { current, sql } = yield* setup();
    const mine = yield* current;
    const other = (installer: string, manager: string) => ({
      ...mine,
      id: "other",
      state: "installing" as const,
      plan: { ...mine.plan, proof: proof({ installer, manager_path: manager }) },
    });
    const native = { ...mine, plan: { ...mine.plan, proof: proof({ installer: "native" }) } };
    assert.isTrue(installerBusy(mine, [other("homebrew_formula", "/x")]));
    assert.isFalse(installerBusy(native, [other("native", "/home/.local/bin/devin")]));
    // A typed command through Homebrew waits for bigbud's own Homebrew update, and the other way.
    const typed = (command: string) => ({
      ...mine,
      plan: {
        ...mine.plan,
        proof: proof({ installer: "user_command", manager_path: "/b", user_command: command }),
      },
    });
    assert.isTrue(
      installerBusy(typed("env A=1 /opt/homebrew/bin/brew upgrade gh"), [
        other("homebrew_cask", "/x"),
      ]),
    );
    assert.isTrue(installerBusy(typed("npm i -g x"), [other("global_npm", "/n")]));
    assert.isFalse(installerBusy(typed("./update"), [other("homebrew_formula", "/x")]));
    assert.isEmpty((yield* operationStore(sql).active).filter(({ id }) => id === "other"));
  }).pipe(Effect.provide(layerMemory())),
);

it.effect("renews an old offer before it prepares anything", () =>
  Effect.gen(function* () {
    const { until, worker, current, sql } = yield* setup();
    worker.state.offered = candidate({ version: "3.0.0", digest: "e".repeat(64) });
    yield* until("needs_approval");
    assert.equal((yield* current).version, "3.0.0");
    assert.isEmpty(yield* repairStore(sql).open);
  }).pipe(Effect.provide(layerMemory())),
);

it.effect("treats an updated or pinned tool as nothing to do, not as something to repair", () =>
  Effect.gen(function* () {
    const { until, worker, owner, sql } = yield* setup();
    worker.state.offered = null;
    yield* until("cancelled");
    assert.include((yield* owner.events.snapshot()).history[0]?.title ?? "", "is up to date");
    assert.notInclude(worker.started, "preview");
    assert.isEmpty(yield* repairStore(sql).open);
  }).pipe(Effect.provide(layerMemory())),
);

it.effect("opens no incident when the preview finds the package pinned", () =>
  Effect.gen(function* () {
    const { until, worker, owner, sql } = yield* setup();
    worker.answers.preview = { failure: { code: "pinned" } };
    yield* until("cancelled");
    assert.include((yield* owner.events.snapshot()).history[0]?.description ?? "", "pinned");
    assert.isEmpty(yield* repairStore(sql).open);
  }).pipe(Effect.provide(layerMemory())),
);

it.effect("does not hold bigbud's chats for a program outside bigbud", () =>
  Effect.gen(function* () {
    const { until, deliver, worker, toolUpdates, current } = yield* setup();
    yield* until("waiting_for_tool");
    worker.state.processes = [{ pid: 9, start_time: 1, class: "other", name: "codex" }];
    for (let n = 0; n < 3; n++) yield* deliver;
    assert.isFalse(toolUpdates.isHeld("codex"));
    assert.isNull((yield* current).held);
    worker.state.processes = [];
    yield* until("done");
  }).pipe(Effect.provide(layerMemory())),
);

it.effect("blames a lost connection, not the tool, when nothing changed", () =>
  Effect.gen(function* () {
    const { until, worker, owner, sql } = yield* setup();
    worker.answers.install = { failure: { code: "exit_status" } };
    worker.answers.verify = { failure: { code: "version_unchanged" } };
    yield* until("installing");
    Object.assign(owner.desktop, { facts: () => ({ online: false }) });
    yield* until("failed");
    assert.isEmpty(yield* repairStore(sql).open);
  }).pipe(Effect.provide(layerMemory())),
);

it.effect("looks at the program itself after an interrupted restore", () =>
  Effect.gen(function* () {
    const { until, deliver, worker, owner } = yield* setup();
    worker.answers.verify = { failure: { code: "version_unhealthy" } };
    worker.answers.restore = { state: "unknown" };
    yield* until("verifying");
    for (let n = 0; n < 5 && !worker.started.includes("restore"); n++) yield* deliver;
    worker.answers.verify = { failure: { code: "version_unchanged" } };
    yield* until("failed");
    const [notice] = (yield* owner.events.snapshot()).history;
    assert.include(notice?.description ?? "", "put the old one back");
  }).pipe(Effect.provide(layerMemory())),
);
