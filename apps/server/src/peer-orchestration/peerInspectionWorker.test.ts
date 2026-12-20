import { randomUUID } from "node:crypto";
import { rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";
import { expect, it, vi } from "vitest";
import type { PeerInspectionRequest } from "@bigbud/contracts/server/remotePeer.inspection.ts";
import { ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import { pairedFixture, sample } from "./peerScopedInspection.fixture.ts";
import { makePeerInspectionWorker } from "./peerInspectionWorker.ts";

const run = Effect.runPromise;
const supported = it.runIf(process.platform === "darwin" || process.platform === "linux");
const native = process.env.BIGBUD_TEST_AGENT_BINARY;
const denied = async <A, E>(effect: Effect.Effect<A, E>) => {
  const error = await run(Effect.flip(effect));
  expect(error).toMatchObject({ _tag: "PeerWorkerRefusal", code: "action-not-allowed" });
};

async function fixture(binary?: string) {
  const f = await pairedFixture(binary);
  const worker = { ...f.deps.worker, grantId: f.grant.grantId };
  await run(
    worker.sql`INSERT INTO peer_inspection_enrollments(grant_id,project_id) VALUES(${worker.grantId},${worker.projectId})`,
  );
  const handle = makePeerInspectionWorker(worker);
  const request: PeerInspectionRequest = {
    protocol: "scoped-size-v1",
    dispatchId: randomUUID(),
    workerAuthorityId: worker.authorityId,
    grantId: worker.grantId,
    coordinatorThreadId: ThreadId.make("coordinator"),
    project: "Target",
    workspaceRoot: f.root,
    leaf: "main.ts",
    issuedAt: Date.now(),
    phase: "prepare",
  };
  const call = (patch: Partial<PeerInspectionRequest> = {}) =>
    handle(f.grant, { ...request, ...patch });
  const restart = async () => {
    const next = await f.restart();
    const route = makePeerInspectionWorker({ ...next.deps.worker, grantId: worker.grantId });
    return (patch: Partial<PeerInspectionRequest> = {}) => route(f.grant, { ...request, ...patch });
  };
  const claim = async () => {
    const { ticket } = await run(call());
    const pickup = await run(call({ phase: "pickup", ticket }));
    expect(pickup.state).toBe("claimed");
    return ticket;
  };
  return { ...f, worker, handle, request, call, claim, restart };
}

supported(
  "pins one exact request and commits result and acknowledgement once, with no thread or provider intent",
  async () => {
    const f = await fixture();
    const prepared = await run(f.call());
    expect(prepared).toEqual({
      protocol: f.request.protocol,
      dispatchId: f.request.dispatchId,
      workerAuthorityId: f.worker.authorityId,
      state: "prepared",
      ticket: expect.any(String),
    });
    expect(await run(f.call())).toEqual(prepared);
    const { ticket } = prepared;
    await denied(f.call({ phase: "consume", ticket }));
    await denied(f.call({ phase: "ack", ticket, resultId: randomUUID() }));
    const claimed = await run(f.call({ phase: "pickup", ticket }));
    expect(await run(f.call({ phase: "pickup", ticket }))).toEqual(claimed);
    expect(f.controls.requests).toBe(0);
    const result = await run(f.call({ phase: "consume", ticket }));
    expect(result).toEqual({
      ...prepared,
      state: "result",
      resultId: expect.any(String),
      bytes: Buffer.byteLength(sample),
    });
    expect(await run(f.call({ phase: "consume", ticket }))).toEqual(result);
    await denied(f.call({ phase: "ack", ticket, resultId: randomUUID() }));
    const ack = { phase: "ack", ticket, resultId: result.resultId! } as const;
    const acknowledged = await run(f.call(ack));
    expect(acknowledged).toEqual({ ...result, state: "acknowledged" });
    expect(await run(f.call(ack))).toEqual(acknowledged);
    expect(await run(f.call())).toEqual(prepared);
    expect(await run(f.call({ phase: "pickup", ticket }))).toEqual(claimed);
    expect(await run(f.call({ phase: "consume", ticket }))).toEqual(result);
    await denied(f.call({ phase: "cancel", ticket }));
    expect(f.controls.measurements).toBe(1);
    expect(await run(f.b.sql`SELECT 1 FROM peer_children`)).toHaveLength(0);
    expect(await run(f.b.sql`SELECT 1 FROM projection_threads`)).toHaveLength(0);
    const rows = await run(f.b.sql`SELECT * FROM peer_scoped_inspections`);
    expect(rows).toHaveLength(1);
    const visible = JSON.stringify([prepared, claimed, result, acknowledged, rows]);
    for (const secret of [sample, f.root, f.request.leaf, f.grant.coordinatorKeyFingerprint])
      expect(visible).not.toContain(secret);
  },
);

supported(
  "refuses rotated or foreign grants, spoofed fields, aliases, wrong phases and changed leaves before reading",
  async () => {
    const f = await fixture();
    const { ticket } = await run(f.call());
    for (const patch of [
      { workerAuthorityId: "d".repeat(32) },
      { grantId: randomUUID() },
      { coordinatorThreadId: ThreadId.make("other") },
      { issuedAt: f.request.issuedAt - 1 },
      { leaf: "sibling.ts" },
      { leaf: "../main.ts" },
      { workspaceRoot: f.root + "/" },
      { project: "Other" },
      { ticket },
      { resultId: randomUUID() },
      { phase: "pickup" as const },
      { phase: "pickup" as const, ticket: randomUUID() },
    ])
      await denied(f.call(patch));
    await denied(
      f.handle(f.grant, { ...f.request, command: "do not run" } as PeerInspectionRequest),
    );
    await denied(
      f.handle({ ...f.grant, coordinatorKeyFingerprint: `sha256:${"a".repeat(64)}` }, f.request),
    );
    await denied(
      makePeerInspectionWorker({ ...f.worker, grantId: randomUUID() })(f.grant, f.request),
    );
    await rename(join(f.root, "main.ts"), join(f.root, "other.ts"));
    await writeFile(join(f.root, "main.ts"), sample);
    await denied(f.call({ phase: "pickup", ticket }));
    const replacement = { ...f.grant, grantId: randomUUID() };
    await run(f.b.grants.issue({ grant: replacement, localCeiling: replacement.ceiling }));
    await denied(f.call({ phase: "pickup", ticket }));
    await denied(f.handle(replacement, { ...f.request, grantId: replacement.grantId }));
    expect(f.controls.requests).toBe(0);
  },
);

supported(
  "cancels before pickup, after claim, or before ACK without needing an online owner",
  async () => {
    const f = await fixture();
    const live = f.state.reader;
    for (const phase of ["prepare", "pickup", "consume"]) {
      const dispatchId = randomUUID();
      const { ticket } = await run(f.call({ dispatchId }));
      if (phase !== "prepare") await run(f.call({ dispatchId, phase: "pickup", ticket }));
      const result =
        phase === "consume" ? await run(f.call({ dispatchId, phase: "consume", ticket })) : null;
      await denied(f.call({ dispatchId, phase: "cancel", ticket: randomUUID() }));
      f.state.reader = undefined;
      const cancel = { dispatchId, phase: "cancel", ticket } as const;
      const cancelled = await run(f.call(cancel));
      expect(cancelled.state).toBe("cancelled");
      expect(cancelled).not.toHaveProperty("bytes");
      expect(await run(f.call(cancel))).toEqual(cancelled);
      expect(await run(f.call({ dispatchId, phase: "consume", ticket }))).toEqual(cancelled);
      if (result)
        await denied(f.call({ dispatchId, phase: "ack", ticket, resultId: result.resultId! }));
      f.state.reader = live;
    }
    expect(f.controls.measurements).toBe(1);
  },
);

supported(
  "a concurrent consumer cannot read twice, and cancellation on a different socket fences a pending measurement",
  async () => {
    const f = await fixture();
    const ticket = await f.claim();
    const bound = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    f.controls.beforeMeasure = async () => {
      bound.resolve();
      await release.promise;
    };
    const second = makePeerInspectionWorker(f.worker);
    const consume = { ...f.request, phase: "consume", ticket } as const;
    const first = run(f.handle(f.grant, consume));
    try {
      await bound.promise;
      expect((await run(second(f.grant, consume))).state).toBe("uncertain");
      expect((await run(second(f.grant, { ...consume, phase: "cancel" }))).state).toBe("cancelled");
    } finally {
      release.resolve();
    }
    expect((await first).state).toBe("cancelled");
    expect(f.controls.requests).toBe(1);
    expect(f.controls.measurements).toBe(1);
  },
);

supported.each(["bind", "delivery"] as const)("rechecks revocation at %s", async (phase) => {
  const f = await fixture();
  const ticket = await f.claim();
  const revoke = async () => {
    await run(f.b.grants.revoke(f.grant.grantId, new Date().toISOString()));
  };
  if (phase === "bind") f.controls.beforeMeasure = revoke;
  else f.controls.afterMeasure = revoke;
  await denied(f.call({ phase: "consume", ticket }));
  expect(f.controls.measurements).toBe(1);
  expect(await run(f.b.sql`SELECT result_id,bytes FROM peer_scoped_inspections`)).toEqual([
    { result_id: null, bytes: null },
  ]);
});

supported(
  "a durable consuming marker after a crash can return only uncertainty, never a new measurement",
  async () => {
    const f = await fixture();
    const ticket = await f.claim();
    await run(f.b.sql`UPDATE peer_scoped_inspections SET state='consuming' WHERE ticket=${ticket}`);
    const replay = await f.restart();
    expect((await run(replay({ phase: "consume", ticket }))).state).toBe("uncertain");
    expect(f.controls.requests).toBe(0);
    expect((await run(replay({ phase: "cancel", ticket }))).state).toBe("cancelled");
  },
);

supported("retains claims and confirmed result across worker database restarts", async () => {
  const f = await fixture();
  const ticket = await f.claim();
  const consume = { phase: "consume", ticket } as const;
  const result = await run((await f.restart())(consume));
  expect(result.state).toBe("result");
  const recovered = await f.restart();
  expect(await run(recovered(consume))).toEqual(result);
  const ack = { phase: "ack", ticket, resultId: result.resultId! } as const;
  const confirmed = await run(recovered(ack));
  expect(await run((await f.restart())(ack))).toEqual(confirmed);
  expect(f.controls.measurements).toBe(1);
});

supported("bounds receipts and rejects replay after expiry even after reclamation", async () => {
  const f = await fixture();
  const ticket = await f.claim();
  await run(f.b.sql`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<127)
    INSERT INTO peer_scoped_inspections(dispatch_id,grant_id,digest,ticket,state,expires_at)
    SELECT 'f'||i,${f.grant.grantId},'test','ticket'||i,'consuming',${f.request.issuedAt + 60000} FROM n`);
  await denied(f.call({ dispatchId: randomUUID() }));
  const date = vi.spyOn(Date, "now").mockReturnValue(f.request.issuedAt + 60000);
  try {
    await denied(f.call({ phase: "consume", ticket }));
    expect((await run(f.call({ dispatchId: randomUUID(), issuedAt: Date.now() }))).state).toBe(
      "prepared",
    );
    expect(await run(f.b.sql`SELECT 1 FROM peer_scoped_inspections`)).toHaveLength(1);
    await denied(f.call());
  } finally {
    date.mockRestore();
  }
  expect(f.controls.measurements).toBe(0);
});

it.runIf(!!native && ["linux", "darwin"].includes(process.platform))(
  "returns only bytes from a real local scoped-only owner and never opens a provider",
  async () => {
    const f = await fixture(native);
    const ticket = await f.claim();
    const result = await run(f.call({ phase: "consume", ticket }));
    expect(result).toMatchObject({ state: "result", ticket, bytes: Buffer.byteLength(sample) });
    const acknowledged = await run(f.call({ phase: "ack", ticket, resultId: result.resultId! }));
    expect(acknowledged).toEqual({ ...result, state: "acknowledged" });
    expect(await run(f.b.children.listIncompleteStarts(100))).toEqual([]);
  },
);

supported(
  "a cancellation after a pinned measurement prevents publishing the byte count",
  async () => {
    const f = await fixture();
    const ticket = await f.claim();
    f.controls.afterMeasure = async () => {
      await run(f.call({ phase: "cancel", ticket }));
    };
    const result = await run(f.call({ phase: "consume", ticket }));
    expect(result.state).toBe("cancelled");
    expect(result).not.toHaveProperty("bytes");
    expect(await run((await f.restart())({ phase: "consume", ticket }))).toEqual(result);
    expect(f.controls.measurements).toBe(1);
  },
);

supported("rejects an outer transaction and a project rebound before pickup", async () => {
  const f = await fixture();
  const { ticket } = await run(f.call());
  await denied(f.b.sql.withTransaction(f.call({ phase: "pickup", ticket })));
  await run(
    f.b
      .sql`UPDATE projection_projects SET workspace_execution_target_id='ssh:host=fixture' WHERE project_id=${f.worker.projectId}`,
  );
  await denied(f.call({ phase: "pickup", ticket }));
  expect(f.controls.requests).toBe(0);
  expect(await run(f.b.sql`SELECT state FROM peer_scoped_inspections`)).toEqual([
    { state: "prepared" },
  ]);
});
