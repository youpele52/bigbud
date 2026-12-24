import { assert, it } from "@effect/vitest";
import { expect, vi } from "vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { layerMemory } from "../persistence/NodeSqliteClient.ts";
import delivery from "../persistence/Migrations/195_MaintenanceDelivery.ts";
import commands from "../persistence/Migrations/219_MaintenanceCommands.ts";
import sourceRetries from "../persistence/Migrations/197_MaintenanceSourceRetries.ts";
import { programChecks } from "./checks.program.ts";
import { maintenancePolicy } from "./policy.ts";
import { applyPolicy, desktopInstallation, program, remoteInstallation } from "./inventory.ts";
import { allowed } from "./operations.ts";
import type { Owner } from "./owner.ts";

const copilot = {
  evidence: "managed",
  program: program("copilot", "GitHub Copilot", {
    category: "managed",
    canCheck: true,
    canToggle: true,
    canUpdate: true,
    available: "2.0.0",
  }),
};

it.effect(
  "keeps check preferences separate from grants, skipped versions and global changes across restarts",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* delivery;
      yield* commands;
      const policy = maintenancePolicy(sql);
      const initial = yield* policy.read;
      const remote = remoteInstallation({ executionTargetId: "ssh:test", root: "/verified" });
      assert.isFalse(applyPolicy(remote, initial).checksEnabled);
      yield* policy.write(0, initial.policy, {
        id: "copilot",
        enabled: true,
        evidence: copilot.evidence,
      });
      yield* policy.checkedOffer("copilot", copilot.evidence, "2.0.0");
      yield* policy.record("copilot", copilot.evidence, null, "1.5.0");
      const before = yield* policy.read;
      yield* policy.write(1, initial.policy, { id: "copilot", checks: false });
      assert.isTrue(
        yield* Effect.isFailure(policy.write(1, initial.policy, { id: "copilot", checks: true })),
      );
      yield* policy.write(2, { ...initial.policy, intervalDays: 7 });
      const restarted = yield* maintenancePolicy(sql).read;
      assert.deepEqual(restarted.items.get("copilot"), before.items.get("copilot"));
      expect(applyPolicy(copilot, restarted)).toMatchObject({
        enabled: true,
        checksEnabled: false,
      });
      assert.isFalse(yield* Effect.promise(() => allowed({} as Owner, copilot, restarted)));
      yield* policy.write(3, restarted.policy, { id: remote.program.id, checks: true });
      expect(applyPolicy(remote, yield* policy.read)).toMatchObject({
        enabled: false,
        checksEnabled: true,
      });
    }).pipe(Effect.provide(layerMemory())),
);

it.effect(
  "manual checks bypass both pauses and only record the selected offer without enqueueing an install",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* delivery;
      yield* commands;
      const policy = maintenancePolicy(sql);
      const { policy: defaults } = yield* policy.read;
      yield* policy.write(0, { ...defaults, checks: false }, { id: "copilot", checks: false });
      const state = yield* policy.read;
      const desktopRun = vi.fn();
      const request = vi.fn();
      const owner = {
        sql,
        policy,
        desktop: { facts: () => ({ online: true }), run: desktopRun },
        request,
      } as unknown as Owner;
      const checks = programChecks(owner);
      yield* Effect.promise(() => checks.scanRow(copilot, state, false));
      assert.equal((yield* policy.read).items.size, 0);
      yield* Effect.promise(() => checks.checkOne(copilot, state));
      const after = yield* policy.read;
      assert.deepEqual([...after.items.keys()], ["copilot"]);
      expect(after.items.get("copilot")).toMatchObject({
        enabled: 0,
        offered: "2.0.0",
        checked: expect.any(Number),
      });
      expect(checks.describe(copilot, after)).toMatchObject({
        checksEnabled: false,
        enabled: false,
        nextCheck: null,
      });
      expect(desktopRun).not.toHaveBeenCalled();
      expect(request).not.toHaveBeenCalled();
      assert.lengthOf(yield* sql`SELECT id FROM delivery_jobs`, 0);
      const missing = {
        program: program("codex", "Codex", { category: "missing" }),
        evidence: "missing",
      };
      yield* Effect.promise(() =>
        expect(checks.checkOne(missing, state)).rejects.toThrow("unavailable"),
      );
    }).pipe(Effect.provide(layerMemory())),
);

it.effect("scheduled checks report new releases without granting or scheduling installs", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* delivery;
    yield* commands;
    const policy = maintenancePolicy(sql);
    const publish = vi.fn(() => Effect.void);
    const request = vi.fn(async () => ({
      owner_generation: 1,
      outcome: {
        kind: "scheduled",
        data: { is_due: true, within_window: true, next_due_unix_seconds: null },
      },
    }));
    const checks = programChecks({ sql, policy, request, events: { publish } } as unknown as Owner);
    const initial = yield* policy.read;
    yield* policy.write(0, initial.policy, { id: "copilot", checks: false });
    const paused = yield* policy.read;
    yield* Effect.promise(() => checks.scanRow(copilot, paused, false));
    expect(request).not.toHaveBeenCalled();
    yield* policy.write(1, initial.policy, { id: "copilot", checks: true });
    for (let i = 0; i < 2; i++) {
      const state = yield* policy.read;
      yield* Effect.promise(() => checks.scanRow(copilot, state, false));
    }
    expect(publish).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ installationId: "copilot", type: "info" }),
    );
    assert.lengthOf(yield* sql`SELECT id FROM delivery_jobs`, 0);
  }).pipe(Effect.provide(layerMemory())),
);

it.effect(
  "only probes release metadata for opted-in remote checks and rejects disconnected checks",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* delivery;
      yield* commands;
      const policy = maintenancePolicy(sql);
      yield* sourceRetries;
      const target = { executionTargetId: "ssh:test", root: "/verified" };
      const row = remoteInstallation(target);
      const publish = vi.fn(() => Effect.void);
      const getStatus = vi.fn(async () => ({
        phase: "connected",
        root: target.root,
        currentVersion: "1.0.0",
      }));
      const checkRelease = vi.fn(async () => "2.0.0");
      let withinWindow = false;
      const owner = {
        sql,
        policy,
        events: { publish },
        desktop: { facts: () => ({ online: true, metered: false }) },
        remote: { getStatus, checkRelease, listEligibleTargets: async () => [target] },
        request: async ({ action }: { action: string }) =>
          action === "retry"
            ? {
                owner_generation: 1,
                outcome: {
                  kind: "retry",
                  data: { should_retry: false, retry_at_unix_seconds: null },
                },
              }
            : {
                owner_generation: 1,
                outcome: {
                  kind: "scheduled",
                  data: { is_due: true, within_window: withinWindow, next_due_unix_seconds: null },
                },
              },
      } as unknown as Owner;
      const checks = programChecks(owner);
      const initial = yield* policy.read;
      yield* Effect.promise(() => checks.scanRow(row, initial, false));
      expect(getStatus).not.toHaveBeenCalled();
      yield* policy.write(0, initial.policy, { id: row.program.id, checks: true });
      const enabled = yield* policy.read;
      yield* Effect.promise(() => checks.scanRow(row, enabled, false));
      expect(checkRelease).toHaveBeenCalledExactlyOnceWith(target);
      expect(publish).toHaveBeenCalledOnce();
      expect(checks.describe(row, yield* policy.read)).toMatchObject({
        available: "2.0.0",
        enabled: false,
      });
      getStatus.mockResolvedValueOnce({
        phase: "idle",
        root: target.root,
        currentVersion: "1.0.0",
      });
      yield* Effect.promise(() =>
        expect(checks.checkOne(row, enabled)).rejects.toThrow("unavailable"),
      );
      checkRelease.mockRejectedValueOnce(new Error("Offline"));
      yield* Effect.promise(() => checks.scanRow(row, enabled, false));
      yield* Effect.promise(() => checks.scanRow(row, enabled, false));
      expect(checkRelease).toHaveBeenCalledTimes(2);
      expect(checks.describe(row, enabled)).toMatchObject({
        status: "Check unavailable",
        nextCheck: expect.any(Number),
      });
      yield* policy.write(1, initial.policy, {
        id: row.program.id,
        evidence: row.evidence,
        enabled: true,
      });
      const install = yield* policy.read;
      yield* Effect.promise(() => checks.scanRow(row, install, false));
      assert.isNull((yield* policy.read).items.get(row.program.id)?.checked);
      withinWindow = true;
      getStatus.mockResolvedValueOnce({
        phase: "ready-for-reconnect",
        root: target.root,
        currentVersion: "1.1.0",
      });
      yield* Effect.promise(() => checks.scanRow(row, install, false));
      expect(checks.describe(row, install)).toMatchObject({
        status: "ready-for-reconnect",
        installed: "1.1.0",
      });
      yield* policy.write(2, initial.policy, { id: row.program.id, checks: false });
      getStatus.mockClear();
      yield* Effect.promise(() => checks.scanRow(row, install, false));
      expect(getStatus).not.toHaveBeenCalled();
      expect(checkRelease).toHaveBeenCalledTimes(2);
      assert.lengthOf(yield* sql`SELECT id FROM delivery_jobs`, 0);
    }).pipe(Effect.provide(layerMemory())),
);

it.effect("retains manual retry and preferences for a paused program after discovery fails", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* delivery;
    yield* commands;
    const policy = maintenancePolicy(sql);
    const initial = yield* policy.read;
    yield* policy.write(0, initial.policy, { id: "codex", checks: false });
    const state = yield* policy.read;
    const checks = programChecks({
      sql,
      policy,
      external: new Map(),
      desktop: { facts: () => ({ online: true }) },
    } as unknown as Owner);
    const row = {
      evidence: "local",
      program: program("codex", "Codex", { path: "/missing/fixture/codex" }),
    };
    yield* Effect.promise(() =>
      expect(checks.checkOne(row, state)).rejects.toThrow("Check failed"),
    );
    expect(checks.describe(row, state)).toMatchObject({
      canCheck: true,
      checksEnabled: false,
      status: "Check unavailable",
      canUpdate: false,
    });
  }).pipe(Effect.provide(layerMemory())),
);

it.effect("joins a scheduled desktop check instead of reporting a busy updater as failed", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* delivery;
    yield* commands;
    yield* sourceRetries;
    const policy = maintenancePolicy(sql);
    const state = yield* policy.read;
    const facts = {
      online: true,
      state: { enabled: true, status: "up-to-date", availableVersion: null },
    };
    const run = vi.fn(async () => true);
    const owner = {
      sql,
      policy,
      desktop: { facts: () => facts, run },
      request: async () => ({
        owner_generation: 1,
        outcome: {
          kind: "scheduled",
          data: { is_due: true, within_window: false, next_due_unix_seconds: null },
        },
      }),
    } as unknown as Owner;
    const checks = programChecks(owner);
    const row = desktopInstallation(owner.desktop.facts()!);
    yield* Effect.promise(() =>
      Promise.all([checks.scanDesktop(state, false), checks.checkOne(row, state)]),
    );
    expect(run).toHaveBeenCalledOnce();
    expect((yield* policy.read).items.get("desktop")?.checked).toEqual(expect.any(Number));
  }).pipe(Effect.provide(layerMemory())),
);
