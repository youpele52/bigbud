import { Effect, Layer, Schema, Context } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { CommandId, ProjectId, ThreadId, MessageId, ModelSelection } from "@bigbud/contracts";
import type { OpencodeV2AdapterShape } from "../../Services/OpencodeV2/Adapter.ts";
import { createOrchestrationSystem } from "../../../orchestration/Layers/OrchestrationEngine.test.helpers.ts";
import { createHarness } from "../../../orchestration/Layers/ProviderCommandReactor.test.helpers.ts";
import {
  getThreadOrchestrationToolDispatcher,
  setThreadOrchestrationToolDispatcher,
} from "../../../orchestration-tools/ThreadOrchestrationToolDispatcher.ts";
import { threadOrchestrationToolsRouteLayer } from "../../../ws/http.threadTools.ts";
import { isThreadCoordinationRefusal } from "../../../orchestration-tools/ThreadCoordinationConfirmation.result.ts";
import { ServerConfig } from "../../../startup/config.ts";
import { OrchestrationEngineService } from "../../../orchestration/Services/OrchestrationEngine.ts";
import * as NetAddress from "effect/net/NetAddress";

const selection = {
  provider: "opencodeV2",
  subProviderID: "bigbud-v2-fixture",
  model: "synthetic-model",
} as const;
/** Actual authenticated HTTP route + installed canonical dispatcher/engine/SQLite delegation, with a minimal committed-turn provider consumer. */
export const makeV2NativeDelegationFixture = Effect.fn("makeV2NativeDelegationFixture")(
  function* (input: {
    profile: string;
    workspace: string;
    parent: ThreadId;
    runtimeMode?: "full-access" | "approval-required" | "auto-accept-edits";
    consumeChildren?: boolean;
    queuedProvider?: boolean;
  }) {
    let adapter: OpencodeV2AdapterShape | undefined;
    const run = Effect.runPromiseWith(yield* Effect.context());
    const reactor = input.queuedProvider
      ? yield* Effect.promise(() =>
          createHarness({
            baseDir: input.profile,
            workspaceRoot: input.workspace,
            startReactor: false,
            threadModelSelection: selection,
            overrideProvider: (service) => {
              const provider = () => {
                if (!adapter) throw new Error("native reactor provider is not bound");
                return adapter;
              };
              return {
                ...service,
                startSession: (_, request) => provider().startSession(request),
                startSessionFresh: (_, request) => provider().startSession(request),
                sendTurn: (request) => provider().sendTurn(request),
                listSessions: () => provider().listSessions(),
              };
            },
          }),
        )
      : undefined;
    const system = reactor
      ? { engine: reactor.engine, run, dispose: reactor.cleanup }
      : yield* Effect.promise(() => createOrchestrationSystem({ catalog: true }));
    yield* Effect.addFinalizer(() => Effect.promise(() => system.dispose()));
    const projectId = ProjectId.make(reactor ? "project-1" : "native-delegation-project"),
      createdAt = new Date().toISOString();
    if (!reactor) {
      yield* Effect.promise(() =>
        system.run(
          system.engine.dispatch({
            type: "project.create",
            commandId: CommandId.make("delegation-project"),
            projectId,
            title: "Disposable",
            workspaceRoot: input.workspace,
            defaultModelSelection: selection,
            createdAt,
          }),
        ),
      );
    }
    yield* Effect.promise(() =>
      system.run(
        system.engine.dispatch({
          type: "thread.create",
          commandId: CommandId.make("delegation-parent"),
          threadId: input.parent,
          projectId,
          title: "Parent",
          modelSelection: selection,
          runtimeMode: input.runtimeMode ?? "approval-required",
          interactionMode: "default",
          providerRuntimeExecutionTargetId: "local",
          workspaceExecutionTargetId: "local",
          executionTargetId: "local",
          branch: null,
          worktreePath: null,
          createdAt,
        }),
      ),
    );
    const installed = getThreadOrchestrationToolDispatcher()!;
    if (!installed.createThread) throw new Error("real canonical child dispatcher missing");
    const dispatched: Record<string, unknown>[] = [];
    setThreadOrchestrationToolDispatcher({
      ...installed,
      createThread: (request) =>
        Effect.gen(function* () {
          dispatched.push(request);
          const result = yield* Effect.promise(() => system.run(installed.createThread!(request)));
          if (isThreadCoordinationRefusal(result)) return result;
          if (!result.replayed && !reactor && input.consumeChildren !== false) {
            if (!adapter) throw new Error("provider consumer missing");
            const readModel = yield* Effect.promise(() => system.run(system.engine.getReadModel()));
            const child = readModel.threads.find((thread) => thread.id === result.childThreadId)!;
            const childModelSelection = child.modelSelection;
            if (!Schema.is(ModelSelection)(childModelSelection)) {
              throw new Error("Committed child provider is unavailable.");
            }
            // Consume the real committed canonical child turn; no fabricated child IDs or responses.
            const userMessage = child.messages.find(
              (message) => message.id === request.sourceMessageId,
            );
            if (!userMessage) throw new Error("canonical child message not committed");
            yield* adapter.startSession({
              threadId: child.id,
              cwd: input.workspace,
              modelSelection: childModelSelection,
              runtimeMode: child.runtimeMode,
              providerRuntimeExecutionTargetId: child.providerRuntimeExecutionTargetId,
              workspaceExecutionTargetId: child.workspaceExecutionTargetId,
            });
            yield* adapter.sendTurn({
              threadId: child.id,
              modelSelection: childModelSelection,
              input: userMessage.text,
              requestMessageId: MessageId.make(userMessage.id),
            });
          }
          return result;
        }),
    });
    const server = yield* Layer.build(NodeHttpServer.layerTest);
    // Build route and retain exactly the same HTTP server layer instance for its actual port.
    const serving = HttpRouter.serve(threadOrchestrationToolsRouteLayer, {
      disableListenLog: true,
      disableLogger: true,
    }).pipe(
      Layer.provide(Layer.succeedContext(server)),
      Layer.provide(Layer.succeed(OrchestrationEngineService, system.engine)),
      Layer.provide(
        Layer.succeed(ServerConfig, { stateDir: input.profile } as typeof ServerConfig.Service),
      ),
    );
    yield* Layer.build(serving);
    const bound = Context.get(server, HttpServer.HttpServer);
    const address = bound.address;
    if (!NetAddress.isInetAddress(address)) throw new Error("expected real loopback port");
    return {
      port: address.port,
      selection,
      dispatched,
      engine: system.engine,
      run: system.run,
      runQueuedTurns: async () => {
        if (!reactor) throw new Error("native queued reactor was not configured");
        await reactor.startReactor();
        await reactor.drain();
      },
      bind: (value: OpencodeV2AdapterShape) => {
        adapter = value;
      },
    };
  },
);
