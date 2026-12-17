import { maintenanceHandlers } from "./dispatch.ts";
import streams from "../persistence/Migrations/198_DeliveryStreams.ts";
import { it, assert } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { layerMemory } from "../persistence/NodeSqliteClient.ts";
import migrate from "../persistence/Migrations/195_MaintenanceDelivery.ts";
import { nativeWorker } from "../delivery/native.ts";
import { createDispatcher } from "../delivery/dispatcher.ts";
import { maintenanceEvents, maintenanceOwner } from "./events.ts";
import { maintenancePolicy } from "./policy.ts";
import { applyPolicy, desktopInstallation, remoteInstallation, program } from "./inventory.ts";
import { allowed, enqueue, perform, updateHandler } from "./operations.ts";
import type { Owner } from "./owner.ts";
import type { DesktopFacts } from "@bigbud/contracts/server/maintenance.transport.ts";
import { receiveObservation } from "./observations.ts";

function fixture(): DesktopFacts {
  return {
    online: true,
    battery: false,
    metered: false,
    state: {
      status: "available",
      currentVersion: "1.0.0",
      enabled: true,
      availableVersion: "1.1.0",
      downloadedVersion: null,
      downloadPercent: null,
      checkedAt: null,
      errorContext: null,
      canRetry: false,
      platform: "darwin",
      appArch: "arm64",
      hostArch: "arm64",
      runningUnderArm64Translation: false,
      isCodeSigned: true,
    },
  };
}
it.effect(
  "defaults only the eligible desktop on, and binds an opt-in to a verified installation",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* migrate;
      yield* streams;
      const policy = maintenancePolicy(sql);
      const profile = yield* policy.read;
      const app = desktopInstallation(fixture());
      assert.isTrue(applyPolicy(app, profile).enabled);
      const remote = remoteInstallation({ executionTargetId: "ssh:test", root: "/verified" });
      assert.isFalse(applyPolicy(remote, profile).enabled);
      const instance = {
        program: program("gh", "GitHub CLI", { canToggle: true }),
        evidence: "install-A",
      };
      assert.isFalse(applyPolicy(instance, profile).enabled);
      yield* policy.write(0, profile.policy, { id: "gh", enabled: true, evidence: "install-A" });
      const changed = yield* policy.read;
      assert.isTrue(applyPolicy(instance, changed).enabled);
      assert.isFalse(applyPolicy({ ...instance, evidence: "install-B" }, changed).enabled);
      yield* policy.checkedOffer("gh", "install-B", "2.0.0", "install-A");
      yield* policy.checkedOffer("gh", "install-C", "3.0.0", "install-A");
      const refreshed = (yield* policy.read).items.get("gh");
      assert.equal(refreshed?.enabled, 0);
      assert.equal(refreshed?.evidence, "install-B");
      assert.equal(refreshed?.offered, "2.0.0");
    }).pipe(Effect.provide(layerMemory())),
);

it.effect(
  "persists offline alerts once and never creates repair incidents from deferred downloads",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* migrate;
      yield* streams;
      const events = maintenanceEvents(sql);
      const owner = { sql, events } as Owner;
      const row = desktopInstallation(fixture());
      const observation = {
        id: "job",
        version: "1.1.0",
        timestamp: Date.now(),
        phase: "offline" as const,
        code: "ECONNRESET",
      };
      for (let n = 0; n < 2; n++)
        yield* Effect.promise(() => receiveObservation(owner, row, observation));
      yield* events.consume();
      const data = yield* events.snapshot();
      assert.equal(data.notifications.length, 1);
      assert.equal(data.incidents.length, 0);
      yield* Effect.promise(() =>
        receiveObservation(owner, row, {
          ...observation,
          id: "failed",
          phase: "failed",
          code: "ENOSPC",
        }),
      );
      yield* events.consume();
      assert.equal((yield* events.snapshot()).incidents.length, 1);
      yield* Effect.promise(() =>
        receiveObservation(owner, row, {
          ...observation,
          id: "repair:failed",
          phase: "failed",
          code: "ENOSPC",
        }),
      );
      assert.equal((yield* events.snapshot()).incidents.length, 1);
    }).pipe(Effect.provide(layerMemory())),
);

it.effect.skipIf(process.env.BIGBUD_MAINTENANCE_NATIVE_TEST !== "1")(
  "uses both Rust processes to run one eligible download and does not mistake staging for completion",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* migrate;
      yield* streams;
      const delivery = nativeWorker("bigbud-delivery");
      const maintenance = nativeWorker("bigbud-maintenance");
      const dispatcher = createDispatcher(sql, maintenanceOwner, delivery.request);
      try {
        const events = maintenanceEvents(sql);
        const policy = maintenancePolicy(sql);
        const facts = fixture();
        let calls = 0;
        const owner = {
          sql,
          events,
          policy,
          request: maintenance.request,
          desktop: {
            facts: () => facts,
            run: async () => {
              calls++;
              facts.state.status = "downloaded";
              facts.state.downloadedVersion = "1.1.0";
              return true;
            },
          },
        } as unknown as Owner;
        const now = new Date();
        const minute = now.getHours() * 60 + now.getMinutes();
        const initial = yield* policy.read;
        yield* policy.write(0, {
          ...initial.policy,
          startMinute: (minute + 1439) % 1440,
          endMinute: (minute + 3) % 1440,
        });
        const selected = desktopInstallation(facts);
        const state = yield* policy.read;
        const check = () => allowed(owner, selected, state);
        assert.isTrue(yield* Effect.promise(check));
        facts.metered = true;
        assert.isFalse(yield* Effect.promise(check));
        assert.isTrue(
          yield* Effect.promise(() =>
            allowed(owner, selected, { ...state, policy: { ...state.policy, allowMetered: true } }),
          ),
        );
        facts.metered = null;
        assert.isBoolean(yield* Effect.promise(check));
        facts.metered = false;
        facts.battery = true;
        assert.isFalse(yield* Effect.promise(check));
        facts.battery = false;
        for (let n = 0; n < 2; n++)
          yield* Effect.promise(() => enqueue(owner, selected, state, false));
        for (let n = 0; n < 2; n++)
          yield* Effect.promise(() => dispatcher.pump({ update: updateHandler(owner) }));
        assert.equal(calls, 1);
        const handlers = maintenanceHandlers(owner, async () => {});
        for (const phase of ["staged", "started"]) {
          yield* sql`UPDATE delivery_jobs SET state='leased',generation=7,expires=1,lease='lost',receipt=NULL WHERE kind='update'`;
          yield* sql`UPDATE maintenance_receipts SET phase=${phase} WHERE id IN (SELECT id FROM delivery_jobs WHERE kind='update')`;
          yield* Effect.promise(() => dispatcher.pump(handlers));
          assert.equal(
            (yield* sql<{ state: string }>`SELECT state FROM delivery_jobs WHERE kind='update'`)[0]
              ?.state,
            "complete",
          );
          assert.equal(calls, 1);
        }
        yield* events.consume();
        const output = yield* events.snapshot();
        assert.deepEqual(
          output.history.map((n) => n.type),
          ["info", "info"],
        );
        assert.equal(output.incidents.length, 0);
      } finally {
        delivery.close();
        maintenance.close();
      }
    }).pipe(Effect.provide(layerMemory())),
);

it.effect(
  "reconciles an interrupted installation without repeating a write or raising an early incident",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* migrate;
      yield* streams;
      const events = maintenanceEvents(sql);
      const facts = fixture();
      const owner = { sql, events, desktop: { facts: () => facts } } as unknown as Owner;
      const row = desktopInstallation(facts);
      const job = {
        id: "interrupted",
        kind: "update",
        state: "leased",
        attempt: 1,
        lease: null,
        generation: null,
        expires: null,
        due: 0,
        payload: JSON.stringify({
          id: "desktop",
          evidence: row.evidence,
          version: "1.1.0",
          manual: false,
          revision: 0,
          expires: 0,
        }),
      };
      yield* sql`INSERT INTO maintenance_receipts(id,phase,version,updated) VALUES('interrupted','started','1.1.0',0)`;
      const pump = () => updateHandler(owner)(job, async () => true);
      for (let i = 0; i < 2; i++) assert.equal(yield* Effect.promise(pump), "deferred");
      assert.equal((yield* events.snapshot()).incidents.length, 0);
      facts.state.currentVersion = "1.1.0";
      assert.equal(yield* Effect.promise(pump), "delivered");
      assert.equal((yield* events.snapshot()).history[0]?.type, "success");
    }).pipe(Effect.provide(layerMemory())),
);

it.effect("retries confirmed connection loss but never replays an unknown download", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* migrate;
    yield* streams;
    const events = maintenanceEvents(sql);
    const policy = maintenancePolicy(sql);
    const facts = fixture();
    const row = desktopInstallation(facts);
    let calls = 0;
    const owner = {
      sql,
      events,
      policy,
      desktop: {
        facts: () => facts,
        run: async () => {
          calls++;
          facts.lastDownload = {
            phase: "offline",
            id: "download:offline",
            code: "ENOTFOUND",
            version: "1.1.0",
            timestamp: Date.now(),
          };
          return true;
        },
      },
      request: async ({
        action,
        input,
      }: {
        action: string;
        input: { attempts_completed: number };
      }) => {
        assert.equal(action, "retry");
        return {
          owner_generation: 1,
          outcome: {
            kind: "retry",
            data: {
              should_retry: input.attempts_completed < 3,
              retry_at_unix_seconds:
                input.attempts_completed < 3 ? Math.ceil(Date.now() / 1000) + 75 : null,
            },
          },
        };
      },
    } as unknown as Owner;
    const job = {
      id: "download",
      kind: "update",
      state: "leased",
      attempt: 1,
      lease: null,
      generation: null,
      expires: null,
      due: 0,
      payload: JSON.stringify({
        id: "desktop",
        evidence: row.evidence,
        version: "1.1.0",
        manual: true,
        revision: 0,
        expires: Date.now() + 600000,
      }),
    };
    const pump = () => updateHandler(owner)(job, async () => true);
    for (let n = 1; n < 3; n++) {
      assert.equal(yield* Effect.promise(pump), "deferred");
      assert.equal(yield* Effect.promise(pump), "deferred");
      assert.equal(calls, n);
      yield* sql`UPDATE maintenance_receipts SET updated=0 WHERE id='download'`;
    }
    assert.equal(yield* Effect.promise(pump), "delivered");
    assert.equal(calls, 3);
    assert.equal((yield* events.snapshot()).incidents.length, 0);
    const pending = {
      ...owner,
      desktop: {
        ...owner.desktop,
        run: async () => {
          facts.state.status = "downloading";
          return true;
        },
      },
    };
    assert.equal(
      yield* Effect.promise(() => perform(pending, row, async () => true, "other")),
      "uncertain",
    );
  }).pipe(Effect.provide(layerMemory())),
);
