import { randomUUID } from "node:crypto";
import {
  EventId,
  RuntimeItemId,
  type ProviderRuntimeEvent,
  type ProviderSession,
  type ProviderSessionStartInput,
  type ProviderSendTurnInput,
} from "@bigbud/contracts";
import { isRecord } from "../Pi/Adapter.utils.ts";
import {
  createOhMyPiOrchestrationBridge,
  type OhMyPiOrchestrationBridge,
} from "../../../orchestration-tools/OhMyPiOrchestrationBridge.ts";
import type { ServerConfigShape } from "../../../startup/config.ts";
import { createDialogs } from "./Adapter.dialogs.ts";
import { isTerminalWorkerStatus } from "./Adapter.events.subagents.ts";
import { createOhMyPiEventMapper } from "./Adapter.events.ts";
import { approvalMode, history, initialize, prepareSession, record } from "./Adapter.session.ts";
import { turnController, type Emit } from "./Adapter.turn.ts";
import { spawnOhMyPi, type OhMyPiProcess } from "./RpcProcess.ts";

export type Session = Awaited<ReturnType<typeof openSession>>;
export type Config = Pick<ServerConfigShape, "attachmentsDir" | "stateDir" | "host" | "port">;

export async function openSession(
  input: ProviderSessionStartInput,
  config: Config,
  binaryPath: string,
  signal: AbortSignal,
  publish: (event: ProviderRuntimeEvent) => void,
  remove: () => void,
  spawn = spawnOhMyPi,
) {
  const { threadId, sessionEpoch = 0, runtimeMode } = input;
  const prepared = await prepareSession(input, config.stateDir);
  const { args, cwd, targets, access } = prepared;
  const createdAt = new Date().toISOString();
  let updatedAt = createdAt;
  let rpc: OhMyPiProcess | undefined;
  let bridge: OhMyPiOrchestrationBridge | undefined;
  let mapper: ReturnType<typeof createOhMyPiEventMapper> | undefined;
  let turns: ReturnType<typeof turnController> | undefined;
  const stops = new Map<string, (aborted: boolean) => void>();
  let disposed = false;
  let cleanup: Promise<void> | undefined;
  const dialogs = createDialogs(
    (frame) => rpc?.send(frame),
    publish,
    close,
    () => (prepared.remote ? undefined : turns?.state),
  );
  const emit: Emit = (type, payload, turnId) => {
    updatedAt = new Date().toISOString();
    if (type === "turn.completed") {
      dialogs.clear();
      mapper?.clearTurn();
    }
    publish({
      eventId: EventId.make(randomUUID()),
      threadId,
      sessionEpoch,
      provider: "ohMyPi",
      createdAt: updatedAt,
      type,
      payload,
      ...(type === "item.completed" && turnId
        ? { itemId: RuntimeItemId.make(`omp-command-${turnId}`) }
        : {}),
      ...(turnId ? { turnId } : {}),
    } as ProviderRuntimeEvent);
  };
  function close(reason?: string) {
    if (disposed) return cleanup;
    disposed = true;
    signal.removeEventListener("abort", abort);
    const termination = rpc?.close();
    dialogs.clear();
    for (const resolve of stops.values()) resolve(false);
    turns?.close(reason);
    if (turns) {
      emit("session.state.changed", {
        state: reason ? "error" : "stopped",
        reason: reason ?? "session.stopped",
      });
      emit("session.exited", {
        exitKind: reason ? "error" : "graceful",
        recoverable: !!reason,
        ...(reason ? { reason } : {}),
      });
    }
    // Keep ownership until both the transcript lease and the host-tool token are released.
    cleanup = Promise.all([termination, bridge?.cleanup().catch(() => undefined)]).then(() =>
      remove(),
    );
    return cleanup;
  }
  function abort() {
    void close();
  }
  signal.throwIfAborted();
  signal.addEventListener("abort", abort, { once: true });
  try {
    const process = await spawn({
      binaryPath,
      remote: prepared.remote,
      signal,
      cwd,
      args,
      onExit() {
        void close("oh-my-pi RPC process exited.");
      },
      onFrame(frame, send) {
        if (disposed) return;
        if (frame.type === "host_tool_call" || frame.type === "host_tool_cancel") {
          if (frame.type === "host_tool_call" && (!turns?.id || !bridge)) {
            send({
              type: "host_tool_result",
              id: frame.id,
              isError: true,
              result: { content: [{ type: "text", text: "No active oh-my-pi turn." }] },
            });
            return;
          }
          void bridge?.handleFrame(frame).catch(() => close("oh-my-pi host tool response failed."));
          return;
        }
        if (frame.type === "extension_ui_request") {
          if (!turns?.id) {
            if (
              typeof frame.id === "string" &&
              ["select", "ask", "input", "editor", "confirm", "form"].includes(String(frame.method))
            )
              send({ type: "extension_ui_response", id: frame.id, cancelled: true });
          } else dialogs.open(frame, mapper?.map(frame, turns.id) ?? []);
          return;
        }
        if (turns?.id || frame.type.startsWith("subagent_"))
          for (const event of mapper?.map(frame, turns?.id) ?? []) publish(event);
        if (
          frame.type === "subagent_lifecycle" &&
          isRecord(frame.payload) &&
          typeof frame.payload.id === "string" &&
          isTerminalWorkerStatus(frame.payload.status)
        ) {
          stops.get(frame.payload.id)?.(frame.payload.status === "aborted");
        }
        turns?.frame(frame);
      },
    });
    rpc = process;
    if (disposed) {
      await process.close();
      throw new Error("oh-my-pi startup cancelled.");
    }
    const request = process.request;
    await request({ type: "set_ask_dialog", enabled: true });
    const initial = await initialize(request, prepared, input);
    const { sessionId, sessionFile } = initial;
    mapper = createOhMyPiEventMapper({ threadId, sessionEpoch, sessionId });
    bridge = await createOhMyPiOrchestrationBridge({
      stateDir: config.stateDir,
      host: config.host,
      port: config.port,
      threadId,
      providerSessionId: sessionId,
      send(frame) {
        if (typeof frame.type === "string") process.send({ ...frame, type: frame.type });
      },
    });
    if (disposed) {
      await bridge.cleanup();
      throw new Error("oh-my-pi startup cancelled.");
    }
    const { toolNames } = record(await request({ type: "set_host_tools", tools: bridge.tools }));
    if (!Array.isArray(toolNames) || !bridge.tools.every((tool) => toolNames.includes(tool.name)))
      throw new Error("Incomplete oh-my-pi host tool registration.");
    const data = await request({ type: "get_subagents" });
    if (disposed) throw new Error("oh-my-pi startup cancelled.");
    const controller = turnController({
      request,
      initial,
      attachmentsDir: config.attachmentsDir,
      emit,
      confirmMcp(command, turnId, decide) {
        const id = randomUUID();
        const frame = {
          type: "extension_ui_request",
          method: "select",
          approval: true,
          id,
          toolCallId: id,
          options: ["Approve Once", "Deny"],
          title: `Change persistent oh-my-pi MCP configuration on ${targets.providerRuntimeExecutionTargetId}: ${command}? This may affect other sessions.`,
        };
        dialogs.open(frame, mapper!.map(frame, turnId), decide);
      },
      fatal: close,
      isLive: () => !disposed,
    });
    turns = controller;
    function snapshot(): ProviderSession {
      const { model, subProviderID, effortBeforeOverride } = controller.state;
      return {
        provider: "ohMyPi",
        threadId,
        sessionEpoch,
        runtimeMode,
        ...targets,
        cwd,
        createdAt,
        updatedAt,
        model,
        resumeCursor: {
          sessionId,
          sessionFile,
          cwd,
          model,
          subProviderID,
          ...(effortBeforeOverride ? { effortBeforeOverride } : {}),
          ...(prepared.remote
            ? { executionTargetId: targets.providerRuntimeExecutionTargetId }
            : {}),
        },
        ...(disposed
          ? { status: "closed" }
          : controller.id
            ? { status: "running", activeTurnId: controller.id }
            : { status: "ready" }),
      };
    }
    emit("session.started", { resume: snapshot().resumeCursor });
    emit("thread.started", { providerThreadId: sessionId });
    emit("session.state.changed", { state: "ready", reason: "session.started" });
    for (const event of mapper.map({
      type: "response",
      command: "get_subagents",
      success: true,
      data,
    }))
      publish(event);
    async function stopWorkers(nativeIds: readonly string[], strict: boolean) {
      if (!nativeIds.length) return;
      const agents = record(await request({ type: "get_subagents" })).subagents;
      if (disposed || !Array.isArray(agents))
        throw new Error("Unavailable oh-my-pi worker snapshot.");
      const live = new Set(
        agents
          .filter(
            (agent) =>
              isRecord(agent) && (agent.status === "running" || agent.status === "pending"),
          )
          .map((agent) => agent.id),
      );
      const results = await Promise.allSettled(
        [...new Set(nativeIds)].map(async (nativeId) => {
          if (!live.has(nativeId)) {
            if (strict) throw new Error("No running oh-my-pi worker with this ID.");
            return;
          }
          if (stops.has(nativeId)) throw new Error("Worker cancellation already pending.");
          // The terminal frame can precede the command response. Never synthesize a stop
          // from a successful transport response or a missing snapshot row.
          const terminal = new Promise<boolean>((resolve) => stops.set(nativeId, resolve));
          const timer = setTimeout(() => stops.get(nativeId)?.(false), 15000);
          timer.unref();
          try {
            if (
              record(await request({ type: "cancel_subagent", subagentId: nativeId })).cancelled !==
              true
            )
              throw new Error("oh-my-pi worker cancellation rejected.");
            if (!(await terminal)) throw new Error("oh-my-pi worker cancellation not confirmed.");
          } finally {
            clearTimeout(timer);
            stops.delete(nativeId);
          }
        }),
      );
      for (const result of results) if (result.status === "rejected") throw result.reason;
    }
    return {
      snapshot,
      get closing() {
        return disposed;
      },
      close,
      dialogs,
      stopWorker: (nativeId: string) => stopWorkers([nativeId], true),
      stopThreadWorkers: (ids: readonly string[]) => stopWorkers(ids, false),
      controller,
      async send(turn: ProviderSendTurnInput) {
        if (disposed) throw new Error("oh-my-pi session is closing.");
        if (turn.sessionEpoch !== undefined && turn.sessionEpoch !== sessionEpoch)
          throw new Error("Stale oh-my-pi session.");
        if (
          turn.providerModeSelection?.permissions &&
          approvalMode({ runtimeMode, providerModeSelection: turn.providerModeSelection }) !==
            access
        )
          throw new Error("Restart oh-my-pi to change permissions.");
        const turnId = await controller.send(turn);
        return { threadId, turnId, resumeCursor: snapshot().resumeCursor };
      },
      async read() {
        return { threadId, turns: await history(request, sessionId) };
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
