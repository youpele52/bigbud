import { createHash } from "node:crypto";
import { Effect, Option } from "effect";
import { expect, vi } from "vitest";
import type { RemoteAgentConnection } from "../remote-agent/remoteAgentConnection.ts";
import { open, setup } from "../transfer/WorkspaceTransfer.databaseFixture.ts";
import { acknowledgedCopy } from "../transfer/WorkspaceTransfer.copyReplay.ts";
import { runWorkspaceCopy, workspaceCopyGrants } from "../transfer/WorkspaceTransfer.copy.ts";
import { makeWorkspaceDestinationResolver } from "./WorkspaceDestinationResolver.ts";
import { workspaceRemoteMetadata } from "./WorkspaceRemoteMetadata.ts";
import { lookupPublication } from "./WorkspacePublication.ts";
import { publicationRecovery } from "./WorkspacePublication.recovery.ts";
import { supportsWorkspacePublication } from "./WorkspaceOwner.receipt.ts";
import { desktop } from "./WorkspaceLinuxOwners.fixture.ts";

const denied = (): never => {
  throw new Error("local fallback");
};

// A fresh channel per pass, sharing only the private owner journal and database.
// Transport authentication is supplied by the calling test, not by this helper.
export async function verifyRemotePublication(input: {
  db: string;
  target: string;
  source: string;
  destination: string;
  content: Buffer;
  platform?: "darwin" | "linux";
  connect: () => Promise<{ connection: RemoteAgentConnection; agentEpoch?: string }>;
}) {
  const { db, target, source, destination, content } = input;
  const version = createHash("sha256").update(content).digest("hex");
  const epochs = new Set<string>();
  let publishes = 0;
  let lookups = 0;
  for (const revision of [1, 2]) {
    const { connection, agentEpoch: negotiated } = await input.connect();
    try {
      const agentEpoch = negotiated ?? (await connection.handshake()).agentEpoch;
      epochs.add(agentEpoch);
      expect(connection.supportsCapability("workspace.scoped-only")).toBe(true);
      expect(supportsWorkspacePublication(connection)).toBe(true);
      const lease = {
        platform: input.platform ?? "linux",
        connection,
        agentEpoch,
        connectionId: `connection-${revision}`,
        current: () => true,
        check: () => Effect.succeed(undefined),
      };
      const identity = await Effect.runPromise(workspaceRemoteMetadata.identity(lease));
      const owner = {
        ...identity,
        backendId: desktop.backendId,
        executionTargetId: target,
        bindingRevision: revision,
      };
      const current = (id: string) =>
        id === target
          ? { connection, agentEpoch, owner, transport: "remote-agent" as const }
          : undefined;
      const resolver = makeWorkspaceDestinationResolver({
        local: desktop,
        lookupRemote: () => Effect.succeed([owner]),
        currentRemote: current,
        publicationStatus: (proof) =>
          Effect.promise((signal) => lookupPublication(proof, current, signal)),
        inspectRemote: (probe) => workspaceRemoteMetadata.inspect(lease, probe),
        projects: { getById: () => Effect.succeed(Option.none()) },
        catalog: {
          getStartupProjectCatalog: () => Effect.die("catalog"),
          getProjectWorktreePaths: () => Effect.die("worktree"),
        },
      });
      const send = connection.request.bind(connection);
      const wire = vi.spyOn(connection, "request").mockImplementation(async (...args) => {
        const [frame] = args;
        if (
          revision === 2 &&
          !(frame.type === "scopedPublicationRequest" && frame.value.action === "status")
        )
          throw new Error("unexpected recovery I/O");
        const reply = await send(...args);
        if (frame.type === "scopedPublicationRequest") {
          if (frame.value.action === "publish") {
            publishes++;
            throw new Error("dropped owner acknowledgement");
          }
          lookups++;
        }
        return reply;
      });
      await open(db, async (sql, access) => {
        if (revision === 1) {
          const select = async (path: string) => {
            const request = { target: { executionTargetId: target }, path, scope: "file" as const };
            const result = await Effect.runPromise(resolver.resolve(request));
            if (result.status !== "resolved") throw new Error(result.status);
            return { request, destination: result.destination };
          };
          const pair = {
            transferId: "owner-restart",
            source: await select(source),
            destination: await select(destination),
          };
          const task = await setup(sql, access, workspaceCopyGrants(pair));
          expect(
            await runWorkspaceCopy(
              pair,
              task,
              { sql, access, current, resolver },
              new AbortController().signal,
            ),
          ).toEqual({ status: "publicationUncertain" });
          expect(publishes).toBe(1);
        } else {
          const pass = publicationRecovery(sql, {
            access,
            resolver,
            agent: { getConnection: denied, getWorkspaceClient: denied },
          });
          expect(await Effect.runPromise(pass)).toBe(1);
          expect(await Effect.runPromise(pass)).toBe(0);
          expect(
            await Effect.runPromise(sql`SELECT status,result_id FROM workspace_task_receipts`),
          ).toEqual([{ status: "succeeded", result_id: acknowledgedCopy(version) }]);
          expect(wire).toHaveBeenCalledOnce();
        }
      });
    } finally {
      await connection.closeConfirmed(5000);
    }
  }
  expect(epochs.size).toBe(2);
  expect(publishes).toBe(1);
  expect(lookups).toBe(1);
}
