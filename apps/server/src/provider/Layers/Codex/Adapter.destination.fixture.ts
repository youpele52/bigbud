import { Effect, Option } from "effect";
import type * as SqlClient from "effect/sql/SqlClient";
import type { RemoteAgentConnection } from "../../../remote-agent/remoteAgentConnection.ts";
import { MessageId, type ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import {
  messageEvent,
  turnStartEvent,
} from "../../../orchestration-tools/ThreadCoordinationConfirmation.test.helpers.ts";
import { makeWorkspaceAccessView } from "../../../workspace-access/WorkspaceAccessView.ts";
import { makeWorkspaceDestinationResolver } from "../../../workspace-access/WorkspaceDestinationResolver.ts";
import { makeWorkspaceTaskAccess } from "../../../workspace-access/WorkspaceTaskAccess.ts";
import { makeWorkspaceTurnCoordinator } from "../../../workspace-access/WorkspaceTurnCoordinator.ts";

export async function makeOfflineWorkspace(
  sql: SqlClient.SqlClient,
  connection: RemoteAgentConnection,
  threadId: ThreadId,
  sessionEpoch: number,
) {
  const { agentEpoch } = await connection.handshake();
  const caller = { threadId, backendId: "offline" };
  const history: ReturnType<typeof messageEvent>[] = [];
  const resolver = makeWorkspaceDestinationResolver({
    local: {
      backendId: caller.backendId,
      executionTargetId: "local",
      hostIdentity: "host",
      accountIdentity: "account",
      platform: "darwin",
      bindingRevision: 1,
    },
    lookupRemote: () => Effect.succeed([]),
    inspectRemote: () => Effect.fail("unavailable" as const),
    projects: { getById: () => Effect.succeed(Option.none()) },
    catalog: {
      getStartupProjectCatalog: () =>
        Effect.succeed({ projectionSequence: 1, remainingCount: 0, projects: [] }),
      getProjectWorktreePaths: () => Effect.die("unexpected worktree request"),
    },
  });
  const access = makeWorkspaceTaskAccess(sql);
  const view = makeWorkspaceAccessView(sql, access, Effect.succeed(caller));
  const coordinator = makeWorkspaceTurnCoordinator({
    access,
    resolver,
    events: { readThreadRecentUserTurnEvents: () => Effect.succeed(history) },
    agent: {
      agentEpoch,
      getConnection: async () => connection,
      getWorkspaceClient: async () => {
        throw new Error("no fallback");
      },
    },
  });
  return {
    view,
    prepare: async (prompt: string) => {
      const sequence = history.length + 2;
      const event = {
        threadId,
        messageId: MessageId.make(`request-${sequence}`),
        commandId: `client-${sequence}`,
      };
      history.push(
        messageEvent({ ...event, sequence: sequence - 1, text: prompt }),
        turnStartEvent({ ...event, sequence }),
      );
      const ready = await Effect.runPromise(
        coordinator.prepare({ threadId, messageId: event.messageId, sequence, sessionEpoch }),
      );
      if (!ready.turn) throw new Error(ready.notice);
      const task = await Effect.runPromise(access.findOpen(caller));
      const id = (operation: string) => {
        const value = task?.task.grants.find((grant) => grant.operation === operation)?.destination
          .id;
        if (!value || !ready.notice.includes(value))
          throw new Error(`Missing ${operation} destination`);
        return value;
      };
      return { turn: ready.turn, input: `${ready.notice}\n\n${prompt}`, id };
    },
  };
}
