import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlClient as Sql } from "effect/sql/SqlClient";
import { layerMemory } from "../../persistence/NodeSqliteClient.ts";
import {
  candidate,
  fakeOwner,
  migrateMaintenance,
  proof,
  readyProvider,
  setPolicy,
} from "../maintenance.fixture.ts";
import { DAY_MS, operationStore, type Operation } from "../update/Operation.store.ts";
import { operationHandler } from "../update/Operation.ts";
import { followRepairs } from "./RepairThread.confirm.ts";
import { repairIncidents } from "./RepairThread.draft.ts";
import { decideNewIncidents, repairThreadHandler } from "./RepairThread.send.ts";

const noOutput = async () => ({ text: null });
const failed = (id: string): Operation => ({
  id,
  tool: "gh",
  state: "failed",
  version: "2.0.0",
  manual: true,
  plan: {
    name: "GitHub CLI",
    path: "/opt/homebrew/bin/gh",
    evidence: "e",
    installed: "1.0.0",
    proof: proof({ tool: "git_hub_cli" }),
    candidate: candidate(),
    command: ["brew", "upgrade", "--formula", "gh"],
    installerLabel: "Homebrew",
    autoInstall: true,
  },
  changes: [],
  services: [],
  servicesShared: false,
  keepsOld: true,
  digest: null,
  approvedDigest: null,
  approvalExpires: null,
  cancelRequested: false,
  held: null,
  waiting: [],
  attempt: 1,
  stepStarted: null,
  restore: false,
  failure: null,
  created: 1,
  updated: 1,
  expires: DAY_MS,
});

const tables = (sql: Sql) =>
  Effect.gen(function* () {
    yield* sql`CREATE TABLE projection_threads (thread_id TEXT PRIMARY KEY, deleted_at TEXT,
      deleting_at TEXT, model_selection_json TEXT)`;
    yield* sql`CREATE TABLE orchestration_command_receipts (command_id TEXT PRIMARY KEY, status TEXT)`;
  });
const used = (sql: Sql, provider: string, sequence: number, target: string | null = "local") =>
  sql`INSERT INTO maintenance_human_model_selections(sequence,owner,source_event_id,source_command_id,
    source_thread_id,source_message_id,provider_instance_id,provider_kind,model_selection_json,
    execution_targets_json,accepted_at) VALUES(${sequence},'local-profile',${`e${sequence}`},'c','t','m',
    ${provider},${provider},${JSON.stringify({ provider, model: `${provider}-model` })},
    ${JSON.stringify({ executionTargetId: target })},'now')`;

const job = (id: string) =>
  ({ id: `repair-thread:${id}`, payload: JSON.stringify({ id }) }) as never;

const setup = Effect.gen(function* () {
  yield* migrateMaintenance;
  const sql = yield* SqlClient.SqlClient;
  yield* tables(sql);
  const fake = fakeOwner(sql);
  const report = Effect.fn("report")(function* (id: string) {
    yield* operationStore(sql).insert(failed(id));
    yield* fake.owner.events.publish(
      {
        id,
        installationId: "gh",
        timestamp: Date.now(),
        type: "error",
        title: "GitHub CLI couldn’t update",
        description: "Open Maintenance to review the prepared fix.",
      },
      { version: "2.0.0", installed: "1.0.0", phase: "install", code: "exit_status" },
    );
  });
  const incidents = Effect.promise(() => repairIncidents(fake.owner, noOutput));
  const send = (id: string) =>
    Effect.promise(() => repairThreadHandler(fake.owner, noOutput)(job(id), async () => true));
  return { ...fake, sql, report, incidents, send };
});

it.effect("prepares the same unsent draft every time and sends nothing", () =>
  Effect.gen(function* () {
    const { sql, owner, report, incidents, dispatched } = yield* setup;
    yield* used(sql, "claudeAgent", 1);
    yield* used(sql, "codex", 2);
    yield* report("one");
    yield* Effect.promise(() => decideNewIncidents(owner));
    const [first] = yield* incidents;
    const [second] = yield* incidents;
    assert.deepEqual(first, second);
    assert.equal(first?.draft?.modelSelection?.provider, "codex");
    assert.isNull(first?.draft?.modelNote ?? null);
    assert.include(first?.draft?.prompt ?? "", "Do not stop at a diagnosis.");
    assert.include(first?.draft?.prompt ?? "", "brew upgrade --formula gh");
    assert.isEmpty(dispatched);
  }).pipe(Effect.provide(layerMemory())),
);

it.effect("names the replacement when the last-used provider is not ready", () =>
  Effect.gen(function* () {
    const { sql, report, incidents, providers } = yield* setup;
    yield* report("one");
    assert.isNull((yield* incidents)[0]?.draft?.modelSelection ?? null);
    yield* used(sql, "claudeAgent", 1);
    yield* used(sql, "codex", 2);
    providers.splice(0, 1, readyProvider("codex", { status: "error" }));
    const [incident] = yield* incidents;
    assert.equal(incident?.draft?.modelSelection?.provider, "claudeAgent");
    assert.include(incident?.draft?.modelNote ?? "", "claudeAgent-model");
  }).pipe(Effect.provide(layerMemory())),
);

it.effect("sends one automatic prompt per failure, also when delivery repeats", () =>
  Effect.gen(function* () {
    const { sql, owner, report, incidents, dispatched, send } = yield* setup;
    yield* setPolicy(owner, { failureAction: "auto" });
    yield* used(sql, "codex", 1);
    yield* report("one");
    yield* Effect.promise(() => decideNewIncidents(owner));
    yield* send("one");
    assert.deepEqual(
      dispatched.map((command) => command.type),
      ["thread.create", "thread.turn.start"],
    );
    assert.equal((yield* incidents)[0]?.childId, dispatched[0]?.threadId);
    yield* send("one");
    assert.equal(dispatched.length, 2);

    // Crash after the prompt was accepted, before the thread was linked.
    yield* sql`UPDATE maintenance_incidents SET child=NULL`;
    yield* sql`INSERT INTO projection_threads(thread_id) VALUES(${String(dispatched[0]?.threadId)})`;
    yield* sql`INSERT INTO orchestration_command_receipts VALUES(${String(dispatched[1]?.commandId)},'accepted')`;
    yield* send("one");
    assert.equal(dispatched.length, 2);

    // The same version failing the same way again is left to the user.
    yield* report("two");
    yield* Effect.promise(() => decideNewIncidents(owner));
    const second = (yield* incidents).find((incident) => incident.id === "two");
    assert.equal(second?.state, "new");
    assert.isNotNull(second?.draft ?? null);
  }).pipe(Effect.provide(layerMemory())),
);

it.effect("still sends when the window showed the incident first", () =>
  Effect.gen(function* () {
    const { sql, owner, report, send, dispatched } = yield* setup;
    yield* setPolicy(owner, { failureAction: "auto" });
    yield* used(sql, "codex", 1);
    yield* report("one");
    yield* sql`UPDATE maintenance_incidents SET state='presented'`;
    yield* Effect.promise(() => decideNewIncidents(owner));
    yield* send("one");
    assert.equal(dispatched.length, 2);
  }).pipe(Effect.provide(layerMemory())),
);

it.effect("does not send automatically to a remote chat's model or while writes are stopped", () =>
  Effect.gen(function* () {
    const { sql, owner, report, send, dispatched, incidents } = yield* setup;
    yield* setPolicy(owner, { failureAction: "auto" });
    yield* used(sql, "codex", 1, "ssh:elsewhere");
    yield* report("one");
    yield* Effect.promise(() => decideNewIncidents(owner));
    assert.equal((yield* incidents)[0]?.state, "new");

    yield* used(sql, "codex", 2);
    yield* sql`UPDATE maintenance_incidents SET repair_mode=NULL`;
    yield* Effect.promise(() => decideNewIncidents(owner));
    assert.equal((yield* incidents)[0]?.state, "repairing");
    owner.writesStopped = () => true;
    yield* send("one");
    assert.isEmpty(dispatched);
    assert.equal((yield* incidents)[0]?.state, "new");
  }).pipe(Effect.provide(layerMemory())),
);

it.effect("closes an incident only after it finds the wanted version installed", () =>
  Effect.gen(function* () {
    const { sql, owner, report, incidents, threads, worker } = yield* setup;
    yield* report("one");
    const threadId = (yield* incidents)[0]?.draft?.threadId ?? "";
    yield* sql`INSERT INTO projection_threads(thread_id) VALUES(${threadId})`;
    const turn = { turnId: "turn-1", state: "completed" };
    const thread = {
      id: threadId,
      title: "Fix",
      deletedAt: null,
      modelSelection: { provider: "codex", model: "m" },
      session: null,
      latestTurn: turn,
      activities: [],
      proposedPlans: [],
      messages: [],
      tasks: [],
    };
    threads.push(thread);
    const check = Effect.gen(function* () {
      yield* Effect.promise(() => followRepairs(owner));
      const [active] = yield* operationStore(sql).active;
      if (!active) return false;
      const job = { id: "x", payload: JSON.stringify({ id: active.id }) } as never;
      yield* Effect.promise(() => operationHandler(owner)(job, async () => true));
      return true;
    });

    // The agent says it is fixed, but the old version is still there.
    worker.answers.verify = { failure: { code: "old_version" } };
    assert.isTrue(yield* check);
    const [still] = yield* incidents;
    assert.equal(still?.state, "blocked");
    assert.equal(still?.childId, threadId);
    assert.equal((yield* incidents).length, 1);
    assert.isFalse(yield* check);

    worker.answers.verify = {
      result: { version: "2.0.0", newer_than_approved: false, proof: proof() },
    };
    thread.latestTurn = { ...turn, turnId: "turn-2" };
    assert.isTrue(yield* check);
    assert.isEmpty(yield* incidents);
    assert.notInclude(worker.started, "install");
  }).pipe(Effect.provide(layerMemory())),
);

it.effect("asks for Update now instead of checking a repaired typed command by itself", () =>
  Effect.gen(function* () {
    const { sql, owner, report, incidents, threads } = yield* setup;
    yield* report("one");
    yield* sql`UPDATE maintenance_operations
      SET plan=json_set(plan,'$.proof.installer','user_command')`;
    const threadId = (yield* incidents)[0]?.draft?.threadId ?? "";
    yield* sql`INSERT INTO projection_threads(thread_id) VALUES(${threadId})`;
    threads.push({
      id: threadId,
      title: "Fix",
      deletedAt: null,
      modelSelection: { provider: "codex", model: "m" },
      session: null,
      latestTurn: { turnId: "turn-1", state: "completed" },
      activities: [],
      proposedPlans: [],
      messages: [],
      tasks: [],
    });
    yield* Effect.promise(() => followRepairs(owner));
    assert.isEmpty(yield* operationStore(sql).active);
    const [incident] = yield* incidents;
    assert.equal(incident?.state, "blocked");
    assert.include(JSON.stringify(incident), "Choose Update now");
  }).pipe(Effect.provide(layerMemory())),
);

it.effect("offers a new draft after the repair thread is deleted", () =>
  Effect.gen(function* () {
    const { sql, owner, report, incidents } = yield* setup;
    yield* report("one");
    const before = (yield* incidents)[0]?.draft?.threadId ?? "";
    yield* sql`INSERT INTO projection_threads(thread_id) VALUES(${before})`;
    yield* Effect.promise(() => followRepairs(owner));
    assert.equal((yield* incidents)[0]?.childId, before);
    yield* sql`UPDATE maintenance_incidents SET child=NULL,state='new'`;
    yield* sql`UPDATE projection_threads SET deleted_at='now'`;
    yield* Effect.promise(() => followRepairs(owner));
    const early = (yield* incidents)[0]?.draft?.threadId ?? "";
    assert.notEqual(early, before);
    yield* sql`UPDATE maintenance_incidents SET child=${before},thread_id=${before}`;
    yield* Effect.promise(() => followRepairs(owner));
    const [incident] = yield* incidents;
    assert.isNull(incident?.childId ?? null);
    assert.notEqual(incident?.draft?.threadId, before);
  }).pipe(Effect.provide(layerMemory())),
);
