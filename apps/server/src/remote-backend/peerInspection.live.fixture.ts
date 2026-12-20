import type { PeerReviewFocus } from "@bigbud/contracts/server/remotePeer.inspection.ts";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";
import { expect } from "vitest";
import { ProjectId, type ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import type { PeerInspectionRequest } from "@bigbud/contracts/server/remotePeer.inspection.ts";
import { openNode, targetId } from "./peerInspection.backend.fixture.ts";
import { openPeerScopedSsh } from "./peerScoped.ssh.fixture.ts";
import { makePeerInspectionCoordinator } from "../peer-orchestration/peerInspectionCoordinator.ts";
import type { PeerTransport } from "../orchestration-tools/peerDispatch.transport.ts";
const run = Effect.runPromise;
const binary = process.env.BIGBUD_TEST_AGENT_BINARY;
type Node = Awaited<ReturnType<typeof openNode>>;
export const content = "not returned to coordinator";
export async function start(
  compatible = true,
  review = false,
  env: NodeJS.ProcessEnv = {},
  source = content,
  options: { reviewFocus?: PeerReviewFocus; reviewFile?: string } = {},
) {
  let a!: Node, b!: Node;
  const live = await openPeerScopedSsh({
    issueGrant: async ({
      coordinatorOwner,
      workerOwner,
      workspaceRoot,
      coordinatorKeyFingerprint,
    }) => {
      a = await openNode(coordinatorOwner);
      b = await openNode(workerOwner);
      await writeFile(join(workspaceRoot, "main.ts"), source, { flag: "wx" });
      if (options.reviewFile === "src/nested.ts") {
        await mkdir(join(workspaceRoot, "src"));
        await writeFile(
          join(workspaceRoot, "src", "nested.ts"),
          "export function first(a:string[]){return a[a.length]}",
          { flag: "wx" },
        );
      }
      await a.project(ProjectId.make("peer-origin"), "Origin", coordinatorOwner.stateDir);
      await b.project(targetId, "Target", workspaceRoot);
      return b.issue(a.authorityId, coordinatorKeyFingerprint, workspaceRoot, review, options);
    },
  });
  const { pairing, grant } = live;
  const install = async () => {
    expect(a.authorityId).toBe(live.coordinator.authority.authorityId);
    expect(b.authorityId).toBe(live.worker.authority.authorityId);
    expect(a.backendId).not.toBe(b.backendId);
    return b.listen(grant.grantId, binary!, compatible, env);
  };
  await run(a.pairings.save({ connection: pairing, at: pairing.createdAt }));
  expect(
    await run(a.pairings.recordGrant(pairing.pairingId, grant.grantId, pairing.updatedAt)),
  ).toEqual(pairing);
  let connection = await install();
  const client = (threadId: ThreadId, transport: PeerTransport = live.transport) =>
    makePeerInspectionCoordinator({ ...a, threadId }, transport);
  const send = async (
    operation: "review" | "measure" | "inspect" = review ? "review" : "measure",
  ) => {
    const turn = await a.send(
      pairing.label,
      options.reviewFile ?? "main.ts",
      operation,
      options.reviewFocus,
    );
    return { ...turn, client: client(turn.threadId) };
  };
  const request = async (turnId: string) => {
    const [row] = await run(
      a.sql<{
        request_json: string;
        ticket: string | null;
        result_id: string | null;
      }>`SELECT request_json,ticket,result_id FROM peer_inspection_dispatches WHERE turn_id=${turnId}`,
    );
    if (!row) throw new Error("missing dispatch");
    return {
      ...JSON.parse(row.request_json),
      ...(row.ticket ? { ticket: row.ticket } : {}),
    } as PeerInspectionRequest;
  };
  const stop = async () => {
    await b.close();
    await a.close();
  };
  return {
    live,
    send,
    request,
    client,
    get a() {
      return a;
    },
    get b() {
      return b;
    },
    get connection() {
      if (!connection) throw new Error("Unenrolled");
      return connection;
    },
    async restart(enabled = compatible) {
      compatible = enabled;
      await stop();
      const fresh = await live.restartOwners();
      expect(fresh.coordinator.nonce).not.toBe(a.owner.nonce);
      expect(fresh.worker.nonce).not.toBe(b.owner.nonce);
      a = await openNode(fresh.coordinator);
      b = await openNode(fresh.worker);
      connection = await install();
    },
    async close() {
      try {
        await stop();
      } finally {
        await live.close();
      }
    },
  };
}
