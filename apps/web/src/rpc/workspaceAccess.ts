import {
  type WorkspaceAccessApi,
  WORKSPACE_ACCESS_METHODS as methods,
} from "@bigbud/contracts/server/rpc.workspaceAccess.ts";
import * as Duration from "effect/Duration";
import * as Option from "effect/Option";
import { isOptionalWsRpcUnsupported } from "./protocol.optionalRpc";
import type { WsTransport } from "./wsTransport";

export type {
  WorkspaceAccessSnapshot,
  WorkspaceReferenceEntry,
} from "@bigbud/contracts/orchestration/orchestration.workspaceAccess.ts";

export type { WorkspaceAccessApi };

async function optionalRead<T>(method: string, unavailable: T, read: () => Promise<T>): Promise<T> {
  if (isOptionalWsRpcUnsupported(method)) return unavailable;
  try {
    return await read();
  } catch (error) {
    if (isOptionalWsRpcUnsupported(method)) return unavailable;
    throw error;
  }
}

export function createWorkspaceAccessApi(transport: WsTransport): WorkspaceAccessApi {
  const options = { timeout: Option.some(Duration.seconds(10)) };
  return {
    catalog: ({ threadId, query }) =>
      optionalRead(methods.catalog, null, () =>
        transport.request((client) => client[methods.catalog]({ threadId, query }), options),
      ),
    selectPath: ({ threadId, path, entryKind, target }) =>
      optionalRead(methods.selectPath, null, () =>
        transport.request(
          (client) =>
            client[methods.selectPath]({
              threadId,
              path,
              entryKind,
              target:
                target.type === "remote"
                  ? { type: "remote", alias: target.alias }
                  : { type: target.type },
            }),
          options,
        ),
      ),
    selectProject: ({ threadId, choiceId, worktreePath, relativeFile }) =>
      optionalRead(methods.selectProject, null, () =>
        transport.request(
          (client) =>
            client[methods.selectProject]({
              threadId,
              choiceId,
              ...(worktreePath !== undefined ? { worktreePath } : {}),
              ...(relativeFile !== undefined ? { relativeFile } : {}),
            }),
          options,
        ),
      ),
    isolation: ({ threadId, provider }) =>
      optionalRead(methods.isolation, { available: false, selected: false }, () =>
        transport.request(
          (client) => client[methods.isolation]({ threadId, ...(provider ? { provider } : {}) }),
          options,
        ),
      ),
    selectIsolation: ({ threadId, selected, provider }) =>
      transport.request(
        (client) =>
          client[methods.selectIsolation]({
            threadId,
            selected,
            ...(provider ? { provider } : {}),
          }),
        options,
      ),
    get: ({ threadId }) =>
      optionalRead(methods.get, null, () =>
        transport.request((client) => client[methods.get]({ threadId }), options),
      ),
    subscribe({ threadId }, invalidate) {
      if (isOptionalWsRpcUnsupported(methods.subscribe)) return () => {};
      return transport.subscribe(
        (client) => client[methods.subscribe]({ threadId }),
        (event) => {
          if (event.threadId === threadId) invalidate();
        },
        { onResubscribe: invalidate },
      );
    },
    revoke: ({ threadId, taskId, revision }) =>
      transport.request(
        (client) => client[methods.revoke]({ threadId, taskId, revision }),
        options,
      ),
    answer: ({ threadId, taskId, revision, questionId, optionId }) =>
      transport.request(
        (client) => client[methods.answer]({ threadId, taskId, revision, questionId, optionId }),
        options,
      ),
  };
}
