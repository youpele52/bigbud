import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { afterEach, expect, vi } from "vitest";
import { layerMemory } from "../persistence/NodeSqliteClient.ts";
import { checkExternal, installationFingerprint, verifyExternal } from "./external.ts";
import { codexRow, fakeOwner, migrateMaintenance, proof } from "./maintenance.fixture.ts";
import { applyPolicy } from "./inventory.ts";
import { reasonText, versionAtLeast } from "./tools.ts";

vi.mock("node:fs/promises", async (original) => ({
  ...(await original<typeof import("node:fs/promises")>()),
  realpath: async (path: string) => path,
}));
afterEach(() => vi.unstubAllGlobals());

const setup = Effect.gen(function* () {
  yield* migrateMaintenance;
  return fakeOwner(yield* SqlClient.SqlClient);
});

it.effect("offers the exact version, keeps consent across versions and not across installers", () =>
  Effect.gen(function* () {
    const { owner, worker } = yield* setup;
    const row = codexRow();
    yield* Effect.promise(() => checkExternal(owner, row, true));
    assert.equal(row.program.available, "2.0.0");
    assert.isTrue(row.program.canUpdate);
    assert.isTrue(row.program.canToggle);
    assert.equal(row.external?.candidate.version, "2.0.0");

    const { revision, policy } = yield* owner.policy.read;
    yield* owner.policy.write(revision, policy, {
      id: "codex",
      enabled: true,
      evidence: row.evidence,
    });
    worker.state.identified = proof({ observed_version: "2.0.0", evidence_digest: "after" });
    const updated = codexRow();
    yield* Effect.promise(() => checkExternal(owner, updated, true));
    assert.isTrue(applyPolicy(updated, yield* owner.policy.read).enabled);

    worker.state.identified = proof({ manager_identity: "another brew" });
    const moved = codexRow();
    yield* Effect.promise(() => checkExternal(owner, moved, true));
    assert.isFalse(applyPolicy(moved, yield* owner.policy.read).enabled);
  }).pipe(Effect.provide(layerMemory())),
);

it.effect("keeps consent given before bigbud described Homebrew in a new way", () =>
  Effect.gen(function* () {
    const { owner, worker } = yield* setup;
    const script = fileURLToPath(import.meta.url);
    const formula = proof({ installer: "homebrew_formula", manager_path: script });
    worker.state.identified = formula;
    const { program } = codexRow();
    const earlier = (identity: string) =>
      installationFingerprint("codex", program.path ?? "", {
        ...formula,
        manager_identity: identity,
      });
    const consent = Effect.fn(function* (evidence: string) {
      const { revision, policy } = yield* owner.policy.read;
      yield* owner.policy.write(revision, policy, { id: "codex", enabled: true, evidence });
      const row = codexRow();
      yield* Effect.promise(() => checkExternal(owner, row, true));
      return applyPolicy(row, yield* owner.policy.read).enabled;
    });
    const digest = createHash("sha256").update(readFileSync(script)).digest("hex");
    assert.isTrue(yield* consent(earlier(digest)));
    assert.isFalse(yield* consent(earlier("another script")));
  }).pipe(Effect.provide(layerMemory())),
);

it.effect("explains why a copy it cannot identify is not updatable", () =>
  Effect.gen(function* () {
    const { owner, worker } = yield* setup;
    worker.state.identified = null;
    const row = codexRow();
    yield* Effect.promise(() => checkExternal(owner, row, true));
    assert.isFalse(row.program.canUpdate);
    assert.isFalse(row.program.canToggle);
    assert.equal(row.program.reason, reasonText("unknown_installer"));
    assert.isUndefined(row.external);
  }).pipe(Effect.provide(layerMemory())),
);

it.effect("does not go back to the release source before the interval has passed", () =>
  Effect.gen(function* () {
    const { owner, worker } = yield* setup;
    worker.state.offered = null;
    const row = codexRow();
    yield* Effect.promise(() => checkExternal(owner, row, false));
    assert.equal(row.program.status, "Current");
    worker.state.offered = null;
    const actions: unknown[] = [];
    const counted = {
      ...owner,
      request: (message: Record<string, unknown>) => {
        actions.push(message.action);
        return owner.request(message);
      },
    };
    yield* Effect.promise(() => checkExternal(counted, codexRow(), false));
    assert.deepEqual(actions, ["identify"]);
  }).pipe(Effect.provide(layerMemory())),
);

it.effect("verifies an install from fresh proof, not from the version it showed earlier", () =>
  Effect.gen(function* () {
    const { owner, worker } = yield* setup;
    const row = codexRow();
    yield* Effect.promise(() => checkExternal(owner, row, true));
    assert.isFalse(yield* Effect.promise(() => verifyExternal(owner, row, "2.0.0")));
    worker.state.identified = proof({ observed_version: "2.0.0" });
    assert.isTrue(yield* Effect.promise(() => verifyExternal(owner, row, "2.0.0")));
    worker.state.identified = proof({ observed_version: "2.0.0", manager_identity: "changed" });
    assert.isFalse(yield* Effect.promise(() => verifyExternal(owner, row, "2.0.0")));
  }).pipe(Effect.provide(layerMemory())),
);

it("compares package revisions and zero-padded parts as numbers", () => {
  expect(versionAtLeast("1.57.0_1", "1.57.0")).toBe(true);
  expect(versionAtLeast("1.57.0", "1.57.0_1")).toBe(false);
  expect(versionAtLeast("25.08.0", "25.8.0")).toBe(true);
  expect(versionAtLeast("2.10.0", "2.9.9")).toBe(true);
});
