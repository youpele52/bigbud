import * as fs from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import type { RemoteBackendProfileRecord } from "../persistence/Services/RemoteBackendProfiles.ts";
import { makeRemoteBackendDeployment } from "./deployment.ts";
import {
  makeProductionDeploymentHostTrust,
  makeProductionDeploymentRunner,
} from "./deployment.ssh.owner.production.ts";
import { makeFakeProductionOwner } from "./deployment.ssh.owner.production.test.helpers.ts";
import {
  AUTHORITY,
  makeDeploymentFixture,
  memoryProfileStore,
  REQUEST,
  TARGET,
  type DeploymentFixture,
} from "./deployment.test.helpers.ts";
import type { DeploymentRemoteResult, DeploymentRemoteRunner } from "./deployment.types.ts";
import { makeRemoteBackendManagement, parseBackendRunState } from "./management.ts";

const fixtures: DeploymentFixture[] = [];
afterEach(async () => {
  for (const fixture of fixtures.splice(0)) await fixture.cleanup();
});
const never = new AbortController().signal;
const NOW = "2026-11-27T00:00:00.000Z";

/** Deploys through the fake production owner (the owner's real step script), then manages. */
async function deployed() {
  const fixture = await makeDeploymentFixture();
  fixtures.push(fixture);
  const owner = await makeFakeProductionOwner(fixture);
  const store = memoryProfileStore();
  const live = { owner: () => owner.registration, pollMs: { first: 5, max: 20 } };
  const run = makeProductionDeploymentRunner(live);
  const graph = await fixture.graph("1.2.3", { url: "none" });
  await makeRemoteBackendDeployment({
    approval: async () => ({ approved: true }),
    assertHostTrusted: makeProductionDeploymentHostTrust(live),
    run,
    resolveSource: async () => graph,
    store,
    now: () => "2026-11-17T00:00:00.000Z",
  }).setupRemoteBackend({ executionTargetId: TARGET, requestId: REQUEST, enableBoot: true }, never);
  owner.steps.splice(0);
  const management = makeRemoteBackendManagement({ store, run, now: () => NOW });
  return { fixture, owner, store, management };
}

it("details: profile facts without SSH, then the host's unit state after a refresh", async () => {
  const { owner, management } = await deployed();
  const known = await management.getRemoteBackendDetails({ refresh: false }, never);
  expect(known.backends).toEqual([
    {
      profileId: `rb-${AUTHORITY}`,
      label: "dev@vps.example",
      executionTargetId: TARGET,
      host: { host: "vps.example", user: "dev" },
      version: "1.2.3",
      bootEnabled: true,
      installedAt: "2026-11-17T00:00:00.000Z",
      runState: "unknown",
    },
  ]);
  expect(owner.steps).toEqual([]);
  const checked = await management.getRemoteBackendDetails({ refresh: true }, never);
  expect(checked.backends[0]).toMatchObject({ runState: "running", checkedAt: NOW });
  expect(owner.steps).toEqual([{ kind: "backendStatus", authorityId: AUTHORITY }]);
});

it("stop: one typed owner step, then a fresh status check", async () => {
  const { fixture, owner, management } = await deployed();
  const result = await management.stopRemoteBackend({ profileId: `rb-${AUTHORITY}` }, never);
  expect(result).toEqual({ profileId: `rb-${AUTHORITY}`, runState: "stopped" });
  expect(owner.steps.map((step) => step.kind)).toEqual(["backendStop", "backendStatus"]);
  expect((await fixture.backendLog()).at(-1)).toBe(`stop --authority ${AUTHORITY}`);
  const details = await management.getRemoteBackendDetails({ refresh: false }, never);
  expect(details.backends[0]?.runState).toBe("stopped");
});

it("a backend whose service config is gone reports not-installed and refuses stop", async () => {
  const { fixture, management } = await deployed();
  await fs.rm(join(fixture.home, ".bigbud/backend-services", AUTHORITY, "config-v1"));
  const details = await management.getRemoteBackendDetails({ refresh: true }, never);
  expect(details.backends[0]?.runState).toBe("not-installed");
  await expect(
    management.stopRemoteBackend({ profileId: `rb-${AUTHORITY}` }, never),
  ).rejects.toMatchObject({ code: "not-installed" });
});

const record = (profileId: string, executionTargetId: string): RemoteBackendProfileRecord =>
  ({
    profileId,
    executionTargetId,
    label: "x",
    authorityId: AUTHORITY,
    graphVersion: "9.9.9",
    bootEnabled: false,
    createdAt: NOW,
  }) as RemoteBackendProfileRecord;

function scripted(results: Array<DeploymentRemoteResult | Error>) {
  const calls: string[] = [];
  const base = (async () => {
    throw new Error("unexpected legacy command");
  }) as unknown as DeploymentRemoteRunner;
  const run: DeploymentRemoteRunner = Object.assign(base, {
    backendControl: async (scope: { action: string; executionTargetId: string }) => {
      calls.push(`${scope.action}:${scope.executionTargetId}`);
      const next = results.shift() ?? new Error("no result");
      if (next instanceof Error) throw next;
      return next;
    },
  });
  return { calls, run };
}

it("details: host identity keeps the port; failures stay value-free and per profile", async () => {
  const store = memoryProfileStore();
  store.rows.push(
    record("rb-a", "ssh:host=box&user=me&port=2222&transport=agent"),
    record("rb-b", "ssh:host=box&user=me&transport=agent"),
  );
  const { calls, run } = scripted([
    { code: 1, stdout: "secret remote text", stderr: "" },
    new Error("owner exploded with /home/me/secret"),
  ]);
  const management = makeRemoteBackendManagement({ store, run, now: () => NOW });
  const { backends } = await management.getRemoteBackendDetails({ refresh: true }, never);
  expect(calls).toEqual([
    "status:ssh:host=box&user=me&port=2222&transport=agent",
    "status:ssh:host=box&user=me&transport=agent",
  ]);
  expect(backends.map((entry) => entry.host)).toEqual([
    { host: "box", user: "me", port: "2222" },
    { host: "box", user: "me" },
  ]);
  expect(backends.map((entry) => [entry.runState, entry.checkMessage])).toEqual([
    ["unknown", "The host's backend status could not be read."],
    ["unknown", "The host could not be checked."],
  ]);
});

it("refreshing one profile checks only that host; an unknown profile is not-found", async () => {
  const store = memoryProfileStore();
  store.rows.push(record("rb-a", "ssh:a"), record("rb-b", "ssh:b"));
  const status = `bigbud-backend-${AUTHORITY}.service: NeedsRepair; crash-restarts=5\n`;
  const { calls, run } = scripted([{ code: 0, stdout: status, stderr: "" }]);
  const management = makeRemoteBackendManagement({ store, run, now: () => NOW });
  const { backends } = await management.getRemoteBackendDetails(
    { refresh: true, profileId: "rb-b" },
    never,
  );
  expect(calls).toEqual(["status:ssh:b"]);
  expect(backends.map((entry) => entry.runState)).toEqual(["unknown", "needs-repair"]);
  await expect(
    management.getRemoteBackendDetails({ refresh: true, profileId: "rb-z" }, never),
  ).rejects.toMatchObject({ code: "not-found" });
});

it("stop: a failed stop is a typed failure; a second stop while one runs is busy", async () => {
  const store = memoryProfileStore();
  store.rows.push(record("rb-a", "ssh:a"));
  let release!: (value: DeploymentRemoteResult) => void;
  const base = (async () => ({ code: 0, stdout: "", stderr: "" })) as DeploymentRemoteRunner;
  const run = Object.assign(base, {
    backendControl: () => new Promise<DeploymentRemoteResult>((resolve) => (release = resolve)),
  });
  const management = makeRemoteBackendManagement({ store, run, now: () => NOW });
  const first = management.stopRemoteBackend({ profileId: "rb-a" }, never);
  await expect(management.stopRemoteBackend({ profileId: "rb-a" }, never)).rejects.toMatchObject({
    code: "busy",
  });
  release({ code: 1, stdout: "", stderr: "remote detail" });
  await expect(first).rejects.toMatchObject({ code: "failed" });
  await expect(management.stopRemoteBackend({ profileId: "rb-x" }, never)).rejects.toMatchObject({
    code: "not-found",
  });
});

it("parses only this authority's backend unit line", () => {
  const other = "f".repeat(32);
  expect(parseBackendRunState(`bigbud-backend-${other}.service: Active; x\n`, AUTHORITY)).toBe(
    "unknown",
  );
  expect(
    parseBackendRunState(
      `bigbud-backend-${AUTHORITY}.service: Disabled; crash-restarts=0`,
      AUTHORITY,
    ),
  ).toBe("stopped");
  expect(
    parseBackendRunState(`bigbud-backend-${AUTHORITY}.service: Starting; c=0`, AUTHORITY),
  ).toBe("starting");
});

it("without backend control the operation is unavailable", async () => {
  const store = memoryProfileStore();
  store.rows.push(record("rb-a", "ssh:a"));
  const run = (async () => ({ code: 0, stdout: "", stderr: "" })) as DeploymentRemoteRunner;
  const management = makeRemoteBackendManagement({ store, run });
  await expect(management.stopRemoteBackend({ profileId: "rb-a" }, never)).rejects.toMatchObject({
    code: "unavailable",
  });
});
