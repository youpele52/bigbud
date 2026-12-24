import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WorkspaceDestination } from "@bigbud/contracts/orchestration/orchestration.workspaceDestination.ts";
import * as Effect from "effect/Effect";
import { it, expect, vi } from "vitest";
import { open, setup } from "../transfer/WorkspaceTransfer.databaseFixture.ts";
import type { RemoteAgentConnection } from "../remote-agent/remoteAgentConnection.ts";
import type { RemoteAgentFrame } from "../remote-agent/remoteAgentProtocol.ts";
import { makeWorkspaceDestinationResolver } from "./WorkspaceDestinationResolver.ts";
import { publicationId, createDigest } from "./WorkspacePublication.ts";
import { publicationRetirement } from "./WorkspacePublication.recovery.ts";
import { stageTicket } from "./WorkspaceOwner.receipt.ts";

const owner = {
  backendId: "backend",
  executionTargetId: "local",
  hostIdentity: "owner",
  accountIdentity: "account",
  platform: process.platform === "darwin" ? ("darwin" as const) : ("linux" as const),
  bindingRevision: 1,
};
const grant = {
  operation: "create",
  destination: WorkspaceDestination.make({
    id: WorkspaceDestination.fields.id.make("file"),
    owner,
    scope: "file",
    revision: 1,
    canonicalRoot: "/fixture",
    rootIdentity: "directory",
    suffix: ["out"],
    leafIdentity: null,
  }),
};
const bytes = Buffer.from("private input");
const version = createHash("sha256").update(bytes).digest("hex");
const digest = createDigest("a".repeat(64), bytes);
const unused = (): never => {
  throw new Error("not an owner operation");
};
const resolver = makeWorkspaceDestinationResolver({
  local: owner,
  lookupRemote: unused,
  inspectRemote: unused,
  projects: { getById: unused },
  catalog: { getProjectWorktreePaths: unused, getStartupProjectCatalog: unused },
});
function fixture() {
  const request = vi.fn(async (frame: RemoteAgentFrame) => {
    if (frame.type !== "scopedPublicationRequest" || frame.value.action !== "retire")
      throw new Error("not a retirement");
    const { requestId, publicationId, version, size } = frame.value;
    return {
      type: "scopedPublicationResponse",
      value: { requestId, publicationId, version, size, status: "retired" },
    };
  });
  const connection = {
    request,
    supportsCapability: () => true,
  } as unknown as RemoteAgentConnection;
  return {
    request,
    agent: {
      getConnection: async () => connection,
      getWorkspaceClient: unused,
      agentEpoch: "fresh",
    },
  };
}

it("binds one immutable stage and never retires an uncommitted, failed or mismatched settlement", async () => {
  await open(":memory:", async (sql, access) => {
    const binding = await setup(sql, access, [grant]);
    const { agent, request } = fixture();
    const retire = publicationRetirement(sql, { access, agent, resolver });
    for (const state of ["unknown", "failed", "rollback", "wrong-version", "confirmed"] as const) {
      const i = { ...binding, grant, invocationId: state, digest };
      await Effect.runPromise(access.reserve(i));
      await Effect.runPromise(access.dispatch(i));
      const register = async (handle: string) =>
        Effect.runPromise(
          access.bindTicket(i, stageTicket(publicationId(i), handle), version, bytes.length),
        );
      await expect(register("first")).resolves.toBeUndefined();
      await expect(register("another")).rejects.toThrow();
      expect(await Effect.runPromise(retire)).toBe(0);
      if (state === "rollback") {
        await Effect.runPromise(
          Effect.flip(
            sql.withTransaction(
              Effect.andThen(access.settle(i, "succeeded", version), Effect.fail("rollback")),
            ),
          ),
        );
      } else if (state === "unknown" || state === "failed")
        await Effect.runPromise(access.settle(i, state));
      else
        await Effect.runPromise(
          access.settle(i, "succeeded", state === "wrong-version" ? "b".repeat(64) : version),
        );
      if (state !== "confirmed") {
        expect(await Effect.runPromise(retire)).toBe(0);
        expect(request).not.toHaveBeenCalled();
        continue;
      }
      expect(await Effect.runPromise(retire)).toBe(1);
      expect(request).toHaveBeenCalledOnce();
      expect(await Effect.runPromise(access.reserve(i))).toMatchObject({ status: "succeeded" });
      await expect(register("late")).rejects.toThrow();
    }
    expect(
      await Effect.runPromise(sql`SELECT 1 FROM workspace_publication_tickets WHERE settled=1`),
    ).toHaveLength(0);
  });
});

it("recovers after losing retirement acknowledgement and pruning the parent without reviving it", async () => {
  const root = await mkdtemp(join(tmpdir(), "retirement-"));
  const db = join(root, "store.sqlite");
  const { agent, request } = fixture();
  try {
    const ticket = await open(db, async (sql, access) => {
      const binding = await setup(sql, access, [grant]);
      const i = { ...binding, grant, digest, invocationId: "original" };
      await Effect.runPromise(access.reserve(i));
      await Effect.runPromise(access.dispatch(i));
      const id = stageTicket(publicationId(i), "one-shot");
      await Effect.runPromise(access.bindTicket(i, id, version, bytes.length));
      await Promise.all(
        [1, 2].map(() => Effect.runPromise(access.settle(i, "succeeded", version))),
      );
      await Effect.runPromise(sql`DELETE FROM projection_threads`);
      request.mockRejectedValueOnce(new Error("lost ACK"));
      expect(await Effect.runPromise(publicationRetirement(sql, { access, resolver, agent }))).toBe(
        0,
      );
      const retained = await Effect.runPromise(sql`SELECT * FROM workspace_publication_tickets`);
      expect(retained).toHaveLength(1);
      expect(JSON.stringify(retained)).not.toContain(binding.handle);
      expect(JSON.stringify(retained)).not.toContain(bytes.toString());
      return id;
    });
    await open(db, async (sql, access) => {
      const pass = () => Effect.runPromise(publicationRetirement(sql, { access, resolver, agent }));
      const results = await Promise.all([pass(), pass()]);
      expect(results[0]! + results[1]!).toBe(1);
      expect(await pass()).toBe(0);
      expect(await Effect.runPromise(sql`SELECT 1 FROM workspace_tasks`)).toHaveLength(0);
      expect(
        await Effect.runPromise(sql`SELECT 1 FROM workspace_publication_tickets`),
      ).toHaveLength(0);
      for (const [frame] of request.mock.calls)
        expect(frame).toMatchObject({
          value: {
            publicationId: ticket,
            action: "retire",
            handle: "",
            openRequestId: "",
            bindingDigest: "",
          },
        });
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("drains a bounded batch while an offline owner cannot starve later tickets", async () => {
  await open(":memory:", async (sql, access) => {
    const binding = await setup(sql, access, [grant]);
    const { agent, request } = fixture();
    for (let n = 0; n < 65; n++) {
      const i = { ...binding, grant, invocationId: `create-${n}`, digest };
      await Effect.runPromise(access.reserve(i));
      await Effect.runPromise(access.dispatch(i));
      await Effect.runPromise(
        access.bindTicket(i, stageTicket(publicationId(i), `stage-${n}`), version, bytes.length),
      );
      await Effect.runPromise(access.settle(i, "succeeded", version));
    }
    const pass = publicationRetirement(sql, { access, agent, resolver });
    request.mockRejectedValueOnce(new Error("offline"));
    expect(await Effect.runPromise(pass)).toBe(63);
    expect(request).toHaveBeenCalledTimes(64);
    expect(await Effect.runPromise(pass)).toBe(1);
    expect(await Effect.runPromise(pass)).toBe(1);
    expect(await Effect.runPromise(pass)).toBe(0);
    expect(
      await Effect.runPromise(sql`SELECT 1 FROM workspace_task_receipts WHERE status='succeeded'`),
    ).toHaveLength(65);
  });
});
