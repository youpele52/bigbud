import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { afterEach, describe, expect, it, vi } from "vitest";

import { runMigrations } from "../../persistence/Migrations.ts";
import * as NodeSqliteClient from "../../persistence/NodeSqliteClient.ts";
import { ProjectionProjectRepository } from "../../persistence/Services/ProjectionProjects.ts";
import {
  recordTrustedSshTarget,
  registerTrustedSshTargetLoader,
  resetTrustedSshTargetsForTest,
} from "../../ssh/sshTrustedTargets.ts";
import { readSshTargets } from "./GitCore.fetchRoute.hosts.ts";
import { routeSelectedFetch } from "./GitCore.fetchRoute.ts";

/** U14/U15 (finding 6): a trusted or saved bigbud host is a bigbud target without a project. */
const TARGET = "ssh:host=vm.example&user=dev&transport=direct-ssh";
const noProjects = Layer.succeed(ProjectionProjectRepository, {
  listAll: () => Effect.succeed([]),
} as never);

const targetsWith = (seed: (sql: SqlClient.SqlClient) => Effect.Effect<unknown, Error>) =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* runMigrations();
      yield* seed(yield* SqlClient.SqlClient);
      return yield* readSshTargets();
    }).pipe(Effect.provide(Layer.merge(NodeSqliteClient.layerMemory(), noProjects))),
  );

const route = async (targets: Awaited<ReturnType<typeof targetsWith>>) => {
  const owner = { fetch: vi.fn(async () => undefined) };
  const runGit = vi.fn(async () => ({ code: 0, stderr: "" }));
  await routeSelectedFetch(
    {
      operands: { cwd: "/repo", remoteName: "origin", refspecs: [], timeoutMs: 30_000 } as never,
      owner: owner as never,
      targets: async () => targets,
    },
    new AbortController().signal,
    {
      resolveRemoteUrl: async () => "ssh://dev@vm.example/srv/r.git",
      resolveEndpoint: async () => ({ hosts: ["vm.example"], user: "dev", port: 22 }),
      readGitConfig: async () => undefined,
      runGit,
    },
  );
  return { owner: owner.fetch.mock.calls.length, local: runGit.mock.calls.length };
};

afterEach(() => resetTrustedSshTargetsForTest());

describe("bigbud target set beyond projects", () => {
  it("routes a trusted host without a project through the owner", async () => {
    recordTrustedSshTarget(TARGET);
    const targets = await targetsWith(() => Effect.void);
    expect(await route(targets)).toEqual({ owner: 1, local: 0 });
  });

  it("routes a saved target (owner transition record) through the owner", async () => {
    const targets = await targetsWith(
      (sql) => sql`INSERT INTO ssh_target_transition VALUES (${TARGET}, 1, 'r', 'd')`,
    );
    expect(await route(targets)).toEqual({ owner: 1, local: 0 });
  });

  it("routes a host verified in a previous run through the owner after a restart", async () => {
    // Fresh process: no in-process trust record and no durable SQLite row; only the
    // owner's private verified-target record (list_trusted_targets) names the host.
    const unregister = registerTrustedSshTargetLoader(async () => [TARGET]);
    const targets = await targetsWith(() => Effect.void);
    unregister();
    expect(await route(targets)).toEqual({ owner: 1, local: 0 });
  });

  it("fails closed to the owner while the owner's record cannot be read", async () => {
    registerTrustedSshTargetLoader(async () => {
      throw new Error("owner unavailable");
    });
    const targets = await targetsWith(() => Effect.void);
    expect(targets).toBeUndefined();
    expect(await route(targets)).toEqual({ owner: 1, local: 0 });
  });

  it("keeps an unknown third-party host on fenced local Git", async () => {
    const targets = await targetsWith(() => Effect.void);
    expect(targets).toEqual([]);
    expect(await route(targets)).toEqual({ owner: 0, local: 1 });
  });
});
