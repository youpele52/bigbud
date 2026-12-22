import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { vi } from "vitest";
import { layerMemory } from "../../persistence/NodeSqliteClient.ts";
import { checkExternal } from "../external.ts";
import {
  candidate,
  codexRow,
  proof,
  setPolicy,
  setupOperation as setup,
} from "../maintenance.fixture.ts";
import { repairStore } from "../repairThread/RepairThread.store.ts";
import { approveOperation, cancelOperation, startOperation } from "./Operation.ts";
import { DAY_MS, operationStore } from "./Operation.store.ts";

vi.mock("node:fs/promises", async (original) => ({
  ...(await original<typeof import("node:fs/promises")>()),
  realpath: async (path: string) => path,
}));

const list = (changes: unknown[], patch: Record<string, unknown> = {}) => ({
  result: {
    changes,
    services: [],
    services_shared: false,
    digest: "many",
    keeps_old_copy: true,
    ...patch,
  },
});
const change = (name: string, kind = "requested") => ({ name, from: "1.0.0", to: "2.0.0", kind });

it.effect("installs one verified update and releases the provider", () =>
  Effect.gen(function* () {
    const { until, worker, toolUpdates, sql, owner } = yield* setup();
    yield* until("waiting_for_tool");
    assert.isFalse(toolUpdates.isHeld("codex"));
    yield* until("installing");
    assert.isTrue(toolUpdates.isLocked("codex"));
    assert.isFalse(toolUpdates.isHeld("claudeAgent"));
    yield* until("done");
    assert.isFalse(toolUpdates.isHeld("codex"));
    assert.equal(worker.started.filter((step) => step === "install").length, 1);
    assert.equal((yield* owner.events.snapshot()).history[0]?.type, "success");
    assert.isEmpty(yield* repairStore(sql).open);
  }).pipe(Effect.provide(layerMemory())),
);

it.effect("asks before it changes other packages and accepts only the list the user saw", () =>
  Effect.gen(function* () {
    const { until, worker, owner, current, toolUpdates } = yield* setup();
    worker.answers.preview = list([change("codex"), change("ripgrep", "dependency")]);
    yield* until("needs_approval");
    const { id, changes } = yield* current;
    assert.equal(changes.length, 2);
    assert.isFalse(toolUpdates.isHeld("codex"));
    const wrong = yield* Effect.exit(Effect.tryPromise(() => approveOperation(owner, id, "other")));
    assert.equal(wrong._tag, "Failure");
    yield* Effect.promise(() => approveOperation(owner, id, "many"));

    // The list grew between the approval and the install, so the user decides again.
    yield* until("rechecking");
    worker.answers.preview = list([change("codex"), change("ripgrep"), change("zlib")], {
      digest: "more",
    });
    yield* until("needs_approval");
    assert.isFalse(toolUpdates.isHeld("codex"));
    assert.notInclude(worker.started, "install");
  }).pipe(Effect.provide(layerMemory())),
);

it.effect("never installs several packages automatically", () =>
  Effect.gen(function* () {
    const { until, worker, owner, sql } = yield* setup(false);
    worker.answers.preview = list([change("codex"), change("ripgrep", "dependency")]);
    yield* until("cancelled");
    assert.notInclude(worker.started, "install");
    assert.equal((yield* owner.events.snapshot()).history[0]?.type, "info");
    assert.isEmpty(yield* repairStore(sql).open);
  }).pipe(Effect.provide(layerMemory())),
);

it.effect("keeps polling a long install and never starts it twice", () =>
  Effect.gen(function* () {
    const { until, deliver, worker, current } = yield* setup();
    worker.answers.install = { state: "running" };
    yield* until("installing");
    for (let n = 0; n < 5; n++) assert.equal(yield* deliver, "polling");
    assert.equal(worker.started.filter((step) => step === "install").length, 1);
    worker.settle((yield* current).id, { state: "succeeded" });
    yield* until("done");
    assert.equal(worker.started.filter((step) => step === "install").length, 1);
  }).pipe(Effect.provide(layerMemory())),
);

it.effect("judges an install whose result was lost by the files, not by its exit code", () =>
  Effect.gen(function* () {
    const { until, worker, owner } = yield* setup();
    worker.answers.install = { state: "unknown" };
    yield* until("done");
    assert.equal((yield* owner.events.snapshot()).history[0]?.type, "success");
    assert.equal(worker.started.filter((step) => step === "install").length, 1);
  }).pipe(Effect.provide(layerMemory())),
);

it.effect("puts the old copy back when the new one does not start, and opens one incident", () =>
  Effect.gen(function* () {
    const { until, worker, sql } = yield* setup();
    worker.answers.verify = { failure: { code: "version_unhealthy" } };
    yield* until("failed");
    assert.equal(worker.started.at(-1), "restore");
    const incidents = yield* repairStore(sql).open;
    assert.equal(incidents.length, 1);
    assert.equal(incidents[0]?.facts.code, "version_unhealthy");
  }).pipe(Effect.provide(layerMemory())),
);

it.effect(
  "waits again when another installer got there first, and stops at a failed last check",
  () =>
    Effect.gen(function* () {
      const { until, worker, toolUpdates, sql } = yield* setup();
      worker.answers.install = { failure: { code: "installer_busy", stage: "preflight" } };
      yield* until("installing");
      yield* until("waiting_for_tool");
      assert.isFalse(toolUpdates.isLocked("codex"));
      worker.answers.install = { failure: { code: "approval_changed", stage: "preflight" } };
      yield* until("failed");
      assert.notInclude(worker.started, "verify");
      assert.isFalse(toolUpdates.isHeld("codex"));
      assert.equal((yield* repairStore(sql).open).length, 1);
    }).pipe(Effect.provide(layerMemory())),
);

it.effect("cancels before installing, and expires with a notice", () =>
  Effect.gen(function* () {
    const { until, owner, current, sql } = yield* setup();
    yield* until("waiting_for_tool");
    yield* Effect.promise(async () =>
      cancelOperation(owner, (await Effect.runPromise(current)).id),
    );
    yield* until("cancelled");

    yield* Effect.promise(() =>
      startOperation(owner, owner.external.get("codex") ?? codexRow(), true),
    );
    const row = codexRow();
    yield* Effect.promise(() => checkExternal(owner, row, true));
    yield* Effect.promise(() => startOperation(owner, row, true));
    yield* until("waiting_for_tool");
    yield* sql`UPDATE maintenance_operations SET expires=${Date.now() - DAY_MS}
      WHERE state='waiting_for_tool'`;
    yield* until("expired");
    assert.equal((yield* owner.events.snapshot()).history[0]?.type, "warning");
    assert.isEmpty(yield* repairStore(sql).open);
  }).pipe(Effect.provide(layerMemory())),
);

it.effect("waits for programs outside bigbud and names them, but not for other tools", () =>
  Effect.gen(function* () {
    const { until, deliver, worker, current, threads } = yield* setup();
    threads.push({
      id: "claude",
      title: "Claude work",
      deletedAt: null,
      modelSelection: { provider: "claudeAgent", model: "sonnet" },
      session: { status: "running", providerName: "claudeAgent", activeTurnId: "turn" },
      activities: [],
      proposedPlans: [],
      messages: [],
      tasks: [],
    });
    worker.state.processes = [{ pid: 9, start_time: 1, class: "other", name: "codex" }];
    yield* until("waiting_for_tool");
    yield* deliver;
    yield* deliver;
    assert.deepEqual([...(yield* current).waiting], ["codex outside bigbud"]);
    worker.state.processes = [];
    yield* until("done");
  }).pipe(Effect.provide(layerMemory())),
);

it.effect("stops an idle chat only after saving its session, so it can resume", () =>
  Effect.gen(function* () {
    const { until, sessions, sql, toolUpdates } = yield* setup();
    sessions.push({
      threadId: "chat",
      provider: "codex",
      status: "ready",
      resumeCursor: { threadId: "native" },
    });
    yield* until("done");
    assert.isEmpty(sessions);
    const [saved] = yield* sql<{ cursor: string }>`
      SELECT resume_cursor AS cursor FROM maintenance_stopped_sessions WHERE thread_id='chat'`;
    assert.equal(saved?.cursor, JSON.stringify({ threadId: "native" }));
    assert.deepEqual(toolUpdates.stoppedSession("chat" as never)?.resumeCursor, {
      threadId: "native",
    });
  }).pipe(Effect.provide(layerMemory())),
);

it.effect(
  "reviews again when the vendor offers another version, and stops if the owner changed",
  () =>
    Effect.gen(function* () {
      const { until, worker, current, sql } = yield* setup();
      yield* until("rechecking");
      worker.state.offered = candidate({ version: "3.0.0", digest: "e".repeat(64) });
      yield* until("needs_approval");
      assert.equal((yield* current).version, "3.0.0");
      yield* sql`UPDATE maintenance_operations SET state='rechecking',approved_digest='list'`;
      worker.state.identified = proof({ manager_identity: "someone else" });
      yield* until("failed");
      assert.notInclude(worker.started, "install");
    }).pipe(Effect.provide(layerMemory())),
);

it.effect("does not retry a version automatically after it failed its health check", () =>
  Effect.gen(function* () {
    const { until, worker, owner, sql } = yield* setup();
    yield* setPolicy(owner, { failureAction: "draft" });
    worker.answers.verify = { failure: { code: "version_unchanged" } };
    yield* until("failed");
    yield* sql`UPDATE maintenance_incidents SET state='dismissed'`;
    const row = codexRow();
    yield* Effect.promise(() => checkExternal(owner, row, true));
    yield* Effect.promise(() => startOperation(owner, row, false));
    assert.isEmpty(yield* operationStore(sql).active);
  }).pipe(Effect.provide(layerMemory())),
);
