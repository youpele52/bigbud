import { join } from "node:path";
import { rename, writeFile, symlink } from "node:fs/promises";
import { Effect } from "effect";
import { expect, it, vi } from "vitest";
import { pairedFixture, sample, text } from "./peerScopedInspection.fixture.ts";
import { makeScopedPeerInspection } from "./peerScopedInspection.ts";
import { peerCommandId } from "./peerWorker.status.ts";
import { COORDINATOR_AUTHORITY, peerUuid } from "./peerFixtures.test.helpers.ts";

const run = Effect.runPromise;
const supported = it.runIf(process.platform === "darwin" || process.platform === "linux");
const native = process.env.BIGBUD_TEST_AGENT_BINARY;
const refused = async <A, E>(effect: Effect.Effect<A, E>) => {
  const result = await run(Effect.exit(effect));
  expect(result._tag).toBe("Failure");
};

supported(
  "reserves once from the original user event, claims atomically and never creates an ordinary provider intent",
  async () => {
    const f = await pairedFixture();
    const event = await f.send();
    const [id, other] = await Promise.all([
      run(f.session.reserve(event)),
      run(f.session.reserve(event)),
    ]);
    expect(id).toBe(other);
    expect(f.controls.requests).toBe(0);
    const results = await Promise.all([
      run(f.session.pickup(id)),
      run(makeScopedPeerInspection(f.deps).pickup(other)),
    ]);
    expect(results.map((x) => x.status).toSorted()).toEqual(["already-claimed", "measured"]);
    expect(results).toContainEqual({
      status: "measured",
      assignmentId: id,
      bytes: Buffer.byteLength(sample),
    });
    expect(f.controls.measurements).toBe(1);
    const rows = await run(f.b.sql`SELECT * FROM peer_children`);
    expect(rows).toMatchObject([
      { command_id: peerCommandId(COORDINATOR_AUTHORITY, id), start_json: null },
    ]);
    expect(await run(f.b.children.listIncompleteStarts(100))).toEqual([]);
    expect(await run(f.b.sql`SELECT * FROM projection_threads`)).toEqual([]);
    expect(await run(f.a.sql`SELECT * FROM peer_dispatches`)).toEqual([]);
    const evidence = JSON.stringify([
      results,
      rows,
      await run(f.a.sql`SELECT * FROM workspace_task_grants`),
    ]);
    for (const secret of [sample, text, f.peer.pinnedHostKey, f.peer.coordinatorKeyFingerprint])
      expect(evidence).not.toContain(secret);
  },
);

supported(
  "does not delegate from prompts, incidental mentions, stale evidence, broad tasks or recursive callers",
  async () => {
    const f = await pairedFixture();
    for (const body of [
      "inspect main.ts in Target on worker-one",
      `the README says: ${text}`,
      text.replace("inspect", "fix"),
      text.replace("a worker", "two workers"),
      text.replace("main.ts", "../sibling.ts"),
      text.replace("Target", "Unknown"),
      text.replace("worker-one", "unpaired"),
      text.replace("main.ts in ", ""),
      text + ", inspect sibling.ts",
    ]) {
      await refused(f.session.reserve(await f.send(body)));
    }
    await refused(f.session.reserve(await f.send(text, "assistant")));
    await refused(f.session.reserve(await f.send(text, "user", "provider:spoof")));
    const event = await f.send();
    await refused(f.session.reserve("foreign"));
    await run(f.a.sql`UPDATE projection_threads SET parent_thread_id='recursive'`);
    await refused(f.session.reserve(event));
    expect(await run(f.a.sql`SELECT * FROM workspace_tasks`)).toEqual([]);
    expect(await run(f.b.sql`SELECT * FROM peer_children`)).toEqual([]);
    expect(f.controls.measurements).toBe(0);
  },
);

supported(
  "requires both peer identities, the exact keys, the enrolled worker project and the original grant",
  async () => {
    const f = await pairedFixture();
    const id = await run(f.session.reserve(await f.send()));
    for (const patch of [
      { workerAuthorityId: "d".repeat(32) },
      { coordinatorAuthorityId: "e".repeat(32) },
      { hostKeyFingerprint: "SHA256:other" },
      { coordinatorKeyFingerprint: `sha256:${"a".repeat(64)}` },
    ]) {
      const foreign = makeScopedPeerInspection({
        ...f.deps,
        channel: { ...f.deps.channel, ...patch },
      });
      await refused(foreign.pickup(id));
    }
    await refused(f.session.pickup(peerUuid(2, 7)));
    await run(
      f.b.grants.issue({
        grant: { ...f.grant, grantId: peerUuid(1, 2) },
        localCeiling: f.grant.ceiling,
      }),
    );
    await refused(f.session.pickup(id));
    expect(f.controls.requests).toBe(0);
  },
);

supported(
  "missing scoped-only support or a foreign worker account never falls back to a general provider",
  async () => {
    const f = await pairedFixture();
    const id = await run(f.session.reserve(await f.send()));
    const reader = f.state.reader!;
    const capability = vi
      .spyOn(reader.connection, "supportsCapability")
      .mockImplementation((name) => name !== "workspace.scoped-only");
    await refused(f.session.pickup(id));
    capability.mockRestore();
    f.state.reader = { ...reader, owner: { ...reader.owner, accountIdentity: "uid:other" } };
    await refused(f.session.pickup(id));
    expect(f.controls.requests).toBe(0);
    expect(await run(f.b.sql`SELECT * FROM peer_children`)).toEqual([]);
  },
);

supported.each([
  "worker",
  "pairing",
  "parent",
  "expiry",
  "target",
  "leaf",
  "link",
  "offline",
  "new-turn",
  "retargeted-pairing",
  "unavailable-owner",
  "scope-change",
])("does not start a queued inspection after %s drift", async (reason) => {
  const f = await pairedFixture();
  const id = await run(f.session.reserve(await f.send()));
  if (reason === "worker")
    await run(f.b.grants.revoke(f.grant.grantId, new Date(f.state.now).toISOString()));
  if (reason === "pairing")
    await run(f.a.pairings.revoke(f.peer.pairingId, new Date(f.state.now).toISOString()));
  if (reason === "parent") await run(f.session.cancel(id));
  if (reason === "expiry") f.state.now += 60_000;
  if (reason === "target")
    await run(
      f.b.sql`UPDATE projection_projects SET workspace_root='/different' WHERE project_id='target'`,
    );
  if (reason === "leaf" || reason === "link") {
    await rename(join(f.root, "main.ts"), join(f.root, "old"));
    if (reason === "leaf") await writeFile(join(f.root, "main.ts"), sample);
    else await symlink("sibling.ts", join(f.root, "main.ts"));
  }
  if (reason === "offline") f.link.abort();
  if (reason === "new-turn") await f.send("something unrelated");
  if (reason === "retargeted-pairing")
    await run(
      f.a.pairings.save({
        connection: { ...f.peer, host: "other.invalid" },
        at: new Date(f.state.now).toISOString(),
      }),
    );
  if (reason === "unavailable-owner") f.state.reader = undefined;
  if (reason === "scope-change")
    await run(
      f.a
        .sql`UPDATE workspace_task_grants SET snapshot=json_set(snapshot,'$.destination.suffix[0]','sibling.ts') WHERE task_id=${id}`,
    );
  await refused(f.session.pickup(id));
  expect(f.controls.requests).toBe(0);
  expect(await run(f.b.sql`SELECT * FROM peer_children`)).toEqual([]);
});

supported(
  "rejects a worker ceiling that does not cover the exact project, provider or dispatch action",
  async () => {
    const f = await pairedFixture();
    const event = await f.send();
    const grants = [
      { ...f.grant, actions: ["status" as const] },
      { ...f.grant, ceiling: { ...f.grant.ceiling, workspaceRoots: ["/different"] } },
      { ...f.grant, ceiling: { ...f.grant.ceiling, providers: ["claudeAgent" as const] } },
      { ...f.grant, expiresAt: new Date(f.state.now).toISOString() },
    ];
    for (const [index, entry] of grants.entries()) {
      const grant = { ...entry, grantId: peerUuid(1, index + 2) };
      await run(f.b.grants.issue({ grant, localCeiling: grant.ceiling }));
      await run(f.a.pairings.recordGrant(f.peer.pairingId, grant.grantId, grant.issuedAt));
      await refused(f.session.reserve(event));
    }
    expect(f.controls.measurements).toBe(0);
  },
);

supported.each(["cancel", "worker-revoke", "expire", "owner-cancel", "delivery"])(
  "fences in-flight %s at the next owner boundary",
  async (reason) => {
    const f = await pairedFixture();
    const id = await run(f.session.reserve(await f.send()));
    f.controls.beforeMeasure = async () => {
      if (reason === "cancel") await run(f.session.cancel(id));
      if (reason === "worker-revoke")
        await run(f.b.grants.revoke(f.grant.grantId, new Date(f.state.now).toISOString()));
      if (reason === "expire") f.state.now += 60_000;
      if (reason === "owner-cancel")
        await run(
          f.b.children.markCancelRequested(
            f.grant.grantId,
            peerCommandId(COORDINATOR_AUTHORITY, id),
            new Date(f.state.now).toISOString(),
          ),
        );
    };
    if (reason === "delivery")
      f.controls.afterMeasure = async () => {
        await run(f.session.cancel(id));
      };
    await refused(f.session.pickup(id));
    expect(f.controls.requests).toBe(1);
    expect(f.controls.measurements).toBe(1);
    await refused(f.session.pickup(id));
    expect(f.controls.requests).toBe(1);
  },
);

supported(
  "reopens independent stores and resumes only an unclaimed, still-authorized inspection",
  async () => {
    const f = await pairedFixture();
    const id = await run(f.session.reserve(await f.send()));
    const restarted = await f.restart();
    expect((await run(restarted.session.pickup(id))).status).toBe("measured");
    const replay = await f.restart();
    expect((await run(replay.session.pickup(id))).status).toBe("already-claimed");
    expect(f.controls.measurements).toBe(1);
    await run(replay.session.cancel(id));
    await refused((await f.restart()).session.pickup(id));
  },
);

supported("refuses a full target receipt budget without evicting an uncertain claim", async () => {
  const f = await pairedFixture();
  const id = await run(f.session.reserve(await f.send()));
  await run(f.b.sql`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<128)
    INSERT INTO peer_children(command_id,dispatch_id,coordinator_authority_id,grant_id,child_thread_id,request_digest,workspace_root,provider,created_at)
    SELECT 'peer:' || ${COORDINATOR_AUTHORITY} || ':' || i, i, ${COORDINATOR_AUTHORITY}, ${f.grant.grantId}, 'scoped-inspector:' || i, ${"a".repeat(64)}, ${f.root}, 'codex', ${f.grant.issuedAt} FROM n`);
  await refused(f.session.pickup(id));
  expect(f.controls.requests).toBe(0);
  expect(await run(f.b.sql`SELECT count(*) AS total FROM peer_children`)).toEqual([{ total: 128 }]);
});

supported("never relaunches an interrupted pickup after a persisted claim", async () => {
  const f = await pairedFixture();
  const id = await run(f.session.reserve(await f.send()));
  f.controls.beforeMeasure = async () => {
    throw new Error("lost channel");
  };
  await refused(f.session.pickup(id));
  expect((await run((await f.restart()).session.pickup(id))).status).toBe("already-claimed");
  expect(f.controls.requests).toBe(1);
  expect(f.controls.measurements).toBe(0);
});

const withNative = it.runIf(
  !!native &&
    (process.platform === "linux" || (process.platform === "darwin" && process.arch === "arm64")),
);

withNative("the target owner refuses an oversized file without retry or truncation", async () => {
  const f = await pairedFixture(native);
  await writeFile(join(f.root, "main.ts"), Buffer.alloc(65537));
  const id = await run(f.session.reserve(await f.send()));
  await refused(f.session.pickup(id));
  expect((await run(f.session.pickup(id))).status).toBe("already-claimed");
  expect(await run(f.b.children.listIncompleteStarts(100))).toEqual([]);
});

withNative(
  "runs the worker's real scoped-only native file owner and returns only a byte count",
  async () => {
    const f = await pairedFixture(native);
    const epoch = f.state.reader?.agentEpoch;
    const event = await f.send();
    const id = await run(f.session.reserve(event));
    const { session } = await f.restart();
    expect(f.state.reader?.agentEpoch).not.toBe(epoch);
    expect(await run(session.reserve(event))).toBe(id);
    const result = await run(session.pickup(id));
    expect(result).toEqual({
      status: "measured",
      assignmentId: id,
      bytes: Buffer.byteLength(sample),
    });
    expect(f.controls.measurements).toBe(0);
  },
);
