import { assert, it } from "@effect/vitest";
import type { MaintenanceInput } from "@bigbud/contracts/server/maintenance.ts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { expect } from "vitest";
import { layerMemory } from "../persistence/NodeSqliteClient.ts";
import { programChecks } from "./checks.program.ts";
import { applyPolicy, program, type Installation } from "./inventory.ts";
import { candidate, fakeOwner, migrateMaintenance, proof } from "./maintenance.fixture.ts";
import { allowed } from "./operations.ts";
import {
  checkOwnCommand,
  removeOwnCommand,
  saveOwnCommand,
  withOwnCommands,
} from "./ownCommand.ts";
import { ownCommandStore } from "./ownCommand.store.ts";
import type { InstallationProof } from "./worker.ts";

type Save = Extract<MaintenanceInput, { action: "saveCommand" }>;
const save = (patch: Partial<Save> = {}): Save => ({
  action: "saveCommand",
  revision: 0,
  installationId: null,
  name: "ripgrep",
  command: "brew upgrade ripgrep",
  program: "sh",
  website: "https://example.com/tools?x=1",
  automatic: true,
  ...patch,
});
const commandProof = (command: string, patch: Partial<InstallationProof> = {}) =>
  proof({
    tool: "custom",
    installer: "user_command",
    package_id: null,
    user_command: command,
    update_style: "side_by_side",
    ...patch,
  });

const setup = Effect.gen(function* () {
  yield* migrateMaintenance;
  const sql = yield* SqlClient.SqlClient;
  const fake = fakeOwner(sql);
  const asked: Record<string, unknown>[] = [];
  const { request } = fake.owner;
  fake.owner.request = async (message) => {
    if (message.action === "schedule")
      return {
        owner_generation: 1,
        outcome: {
          kind: "scheduled",
          data: { is_due: true, within_window: true, next_due_unix_seconds: null },
        },
      };
    asked.push(message as Record<string, unknown>);
    return request(message);
  };
  fake.worker.state.identified = commandProof("brew upgrade ripgrep");
  fake.worker.state.offered = candidate({ version: "latest", exact_package_id: null });
  const store = ownCommandStore(sql);
  const rows = Effect.fn(function* (listed: ReadonlyArray<Installation> = []) {
    return withOwnCommands(listed, yield* store.list, true);
  });
  return { ...fake, sql, store, asked, rows };
});
const codex = (): Installation => ({
  evidence: "codex",
  program: program("codex", "Codex", { path: "/bin/codex", canSetCommand: true }),
});

it.effect.skipIf(process.platform === "win32")(
  "adds a tool, shows it as a program and lets it update automatically once per interval",
  () =>
    Effect.gen(function* () {
      const { owner, asked, rows } = yield* setup;
      const id = yield* Effect.promise(() => saveOwnCommand(owner, [], save()));
      const [row] = yield* rows();
      assert.equal(row?.program.id, id);
      assert.equal(row?.program.category, "program");
      assert.isTrue(row?.program.addedByUser);
      // Only the site itself is kept, for its icon.
      assert.equal(row?.program.ownCommand?.website, "https://example.com");
      yield* Effect.promise(() => checkOwnCommand(owner, row!));
      assert.deepInclude(asked[0]?.input as object, {
        tool: "custom",
        user_command: "brew upgrade ripgrep",
      });
      assert.isTrue(row!.program.canUpdate);
      assert.isNull(row!.program.available);

      const state = yield* owner.policy.read;
      assert.isTrue(applyPolicy(row!, state).enabled);
      assert.isTrue(yield* Effect.promise(() => allowed(owner, row!, state)));
      yield* owner.policy.record(id, row!.evidence, Date.now());
      const ran = yield* owner.policy.read;
      assert.isFalse(yield* Effect.promise(() => allowed(owner, row!, ran)));
    }).pipe(Effect.provide(layerMemory())),
);

it.effect.skipIf(process.platform === "win32")(
  "replaces the installer of a listed tool until the command is removed",
  () =>
    Effect.gen(function* () {
      const { owner, rows, asked, store } = yield* setup;
      const input = save({ installationId: "codex", name: "ignored", automatic: false });
      yield* Effect.promise(() => saveOwnCommand(owner, [codex()], input));
      const [row] = yield* rows([codex()]);
      assert.equal(row?.program.name, "Codex");
      assert.equal(row?.program.ownCommand?.command, "brew upgrade ripgrep");
      yield* Effect.promise(() => checkOwnCommand(owner, row!));
      assert.deepInclude(asked[0]?.input as object, { tool: "codex", launcher_path: "/bin/codex" });
      assert.isFalse(applyPolicy(row!, yield* owner.policy.read).enabled);

      yield* Effect.promise(() => removeOwnCommand(owner, "codex"));
      assert.isEmpty(yield* store.list);
      assert.isUndefined((yield* rows([codex()]))[0]?.program.ownCommand);
      yield* Effect.promise(() =>
        expect(removeOwnCommand(owner, "claudeAgent")).rejects.toThrow("unavailable"),
      );
    }).pipe(Effect.provide(layerMemory())),
);

it.effect.skipIf(process.platform === "win32")(
  "an edited command needs its own approval, while a new name keeps the last run",
  () =>
    Effect.gen(function* () {
      const { owner, rows } = yield* setup;
      const id = yield* Effect.promise(() => saveOwnCommand(owner, [], save()));
      const [row] = yield* rows();
      yield* owner.policy.record(id, row!.evidence, 1_000);
      const { revision } = yield* owner.policy.read;
      const edit = (patch: Partial<Save>, at: number) =>
        Effect.promise(() =>
          saveOwnCommand(owner, [], save({ installationId: id, revision: at, ...patch })),
        );
      yield* edit({ name: "rg" }, revision);
      assert.equal((yield* owner.policy.read).items.get(id)?.checked, 1_000);

      yield* edit({ command: "npm i -g rg", automatic: false }, revision);
      const state = yield* owner.policy.read;
      const [edited] = yield* rows();
      assert.notEqual(edited!.evidence, row!.evidence);
      assert.isFalse(
        applyPolicy({ ...edited!, program: { ...edited!.program, canToggle: true } }, state)
          .enabled,
      );
      assert.isNull(state.items.get(id)?.checked ?? null);
      // Settings that changed in the meantime are never overwritten.
      yield* Effect.promise(() =>
        expect(saveOwnCommand(owner, [], save({ installationId: id, revision }))).rejects.toThrow(
          "changed",
        ),
      );
    }).pipe(Effect.provide(layerMemory())),
);

it.effect("refuses commands for parts bigbud manages and for tools it does not know", () =>
  Effect.gen(function* () {
    const { owner, rows, store } = yield* setup;
    const managed: Installation = {
      evidence: "m",
      program: program("desktop", "bigbud desktop", { category: "managed" }),
    };
    const listed = yield* rows([managed]);
    assert.isUndefined(listed[0]?.program.canSetCommand);
    for (const installationId of ["desktop", "custom:unknown", "remote:x"])
      yield* Effect.promise(() =>
        expect(saveOwnCommand(owner, listed, save({ installationId }))).rejects.toThrow(),
      );
    assert.isEmpty(yield* store.list);
    assert.isFalse(withOwnCommands([codex()], [], false)[0]?.program.canSetCommand);
  }).pipe(Effect.provide(layerMemory())),
);

it.effect.skipIf(process.platform === "win32")(
  "runs the command from start to finish and stays quiet when an automatic run changed nothing",
  () =>
    Effect.gen(function* () {
      const { owner, worker, rows, sql } = yield* setup;
      const id = yield* Effect.promise(() => saveOwnCommand(owner, [], save()));
      const [row] = yield* rows();
      const state = yield* owner.policy.read;
      const { startOperation, operationHandler } = yield* Effect.promise(
        () => import("./update/Operation.ts"),
      );
      const { operationStore } = yield* Effect.promise(() => import("./update/Operation.store.ts"));
      yield* Effect.promise(() => programChecks(owner).look(row!, state));
      const ready = owner.external.get(id)!;
      worker.answers.preview = {
        result: {
          changes: [{ name: id, from: "1.0.0", to: "latest", kind: "requested" }],
          services: [],
          services_shared: false,
          digest: "list",
          keeps_old_copy: false,
        },
      };
      const handler = operationHandler(owner);
      const update = Effect.fn(function* (manual: boolean, version: string, digest: string) {
        worker.answers.verify = {
          result: {
            version,
            newer_than_approved: false,
            proof: commandProof("brew upgrade ripgrep", {
              observed_version: version,
              evidence_digest: digest,
            }),
          },
        };
        yield* sql`UPDATE maintenance_installations SET checked=NULL WHERE id=${id}`;
        owner.external.set(id, ready);
        yield* Effect.promise(() => startOperation(owner, ready, manual));
        const [active] = yield* operationStore(sql).active;
        const job = {
          id: `operation:${active!.id}`,
          payload: JSON.stringify({ id: active!.id }),
        } as never;
        for (let n = 0; n < 30; n++) yield* Effect.promise(() => handler(job, async () => true));
        assert.equal((yield* operationStore(sql).load(active!.id))?.state, "done");
        assert.isNotNull((yield* owner.policy.read).items.get(id)?.checked ?? null);
        return (yield* owner.events.snapshot()).history.map((notice) => notice.title);
      });
      assert.isEmpty(yield* update(false, "1.0.0", "before"));
      assert.deepEqual(yield* update(true, "1.0.0", "before"), ["ripgrep is still 1.0.0"]);
      assert.equal((yield* update(false, "2.0.0", "after"))[0], "ripgrep updated to 2.0.0");
      assert.equal((yield* update(true, "latest", "after"))[0], "ripgrep: your command finished");
    }).pipe(Effect.provide(layerMemory())),
);

it.effect.skipIf(process.platform === "win32")(
  "keeps the command ready while checks are paused, without running it or contacting a source",
  () =>
    Effect.gen(function* () {
      const { owner, rows, sql } = yield* setup;
      yield* Effect.promise(() => saveOwnCommand(owner, [], save()));
      const { revision, policy } = yield* owner.policy.read;
      yield* owner.policy.write(revision, { ...policy, checks: false });
      const state = yield* owner.policy.read;
      const checks = programChecks(owner);
      const [row] = yield* rows();
      yield* Effect.promise(() => checks.scanRow(row!, state, false));
      assert.isTrue(checks.describe(row!, state).canUpdate);
      assert.isFalse(yield* Effect.promise(() => allowed(owner, row!, state)));
      assert.lengthOf(yield* sql`SELECT id FROM maintenance_operations`, 0);
    }).pipe(Effect.provide(layerMemory())),
);

it.effect.skipIf(process.platform === "win32")(
  "ignores the tool's own check switch and keeps saved consent while the tool is missing",
  () =>
    Effect.gen(function* () {
      const { owner, rows } = yield* setup;
      yield* owner.policy.write(0, (yield* owner.policy.read).policy, {
        id: "codex",
        checks: false,
      });
      yield* Effect.promise(() =>
        saveOwnCommand(owner, [codex()], save({ installationId: "codex", revision: 1 })),
      );
      const state = yield* owner.policy.read;
      const [row] = yield* rows([codex()]);
      const shown = applyPolicy(row!, state);
      assert.isFalse(shown.enabled);
      assert.isTrue(shown.ownCommand?.automatic);
      const ready = { ...row!, program: { ...row!.program, canToggle: true } };
      assert.isTrue(yield* Effect.promise(() => allowed(owner, ready, state)));
    }).pipe(Effect.provide(layerMemory())),
);

it.effect.skipIf(process.platform === "win32")(
  "refuses to change or remove a command while its tool is being updated",
  () =>
    Effect.gen(function* () {
      const { owner, rows, store } = yield* setup;
      const id = yield* Effect.promise(() => saveOwnCommand(owner, [], save()));
      const [row] = yield* rows();
      yield* Effect.promise(() => checkOwnCommand(owner, row!));
      const { startOperation } = yield* Effect.promise(() => import("./update/Operation.ts"));
      yield* Effect.promise(() => startOperation(owner, row!, true));
      const { revision } = yield* owner.policy.read;
      const edit = save({ installationId: id, revision, command: "npm i -g rg" });
      yield* Effect.promise(() =>
        expect(saveOwnCommand(owner, [], edit)).rejects.toThrow("being updated"),
      );
      yield* Effect.promise(() =>
        expect(removeOwnCommand(owner, id)).rejects.toThrow("being updated"),
      );
      assert.equal((yield* store.list)[0]?.command, "brew upgrade ripgrep");
    }).pipe(Effect.provide(layerMemory())),
);
