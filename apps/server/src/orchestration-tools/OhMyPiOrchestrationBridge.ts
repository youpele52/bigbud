import { isPeerToolName, peerToolsOfferedTo } from "./peerTools.shared.ts";
import { createHash } from "node:crypto";
import { ohMyPiRequests, ohMyPiTools } from "./OhMyPiOrchestrationBridge.tools.ts";
import { deleteThreadOrchestrationToolAuth } from "./ThreadOrchestrationToolAuth.ts";
import {
  prepareThreadOrchestrationSessionAuth,
  resolveThreadOrchestrationHttpConfig,
  THREAD_ORCHESTRATION_API_PATH,
  type ThreadOrchestrationSessionBridgeInput,
} from "./threadOrchestrationBridge.shared.ts";

type Frame = Record<string, unknown>;
export interface OhMyPiOrchestrationBridgeInput extends ThreadOrchestrationSessionBridgeInput {
  readonly send: (frame: Frame) => void;
}
export interface OhMyPiOrchestrationBridge {
  readonly tools: typeof ohMyPiTools;
  readonly handleFrame: (frame: unknown) => Promise<void>;
  readonly cleanup: () => Promise<void>;
}
function record(value: unknown): value is Frame {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function identifier(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}
function content(text: string) {
  return { content: [{ type: "text", text }] };
}

export async function createOhMyPiOrchestrationBridge(
  input: OhMyPiOrchestrationBridgeInput,
): Promise<OhMyPiOrchestrationBridge> {
  const { stateDir, threadId, send } = input;
  const { token } = await prepareThreadOrchestrationSessionAuth({ stateDir, threadId });
  const config = resolveThreadOrchestrationHttpConfig(input, token);
  const url = `http://${config.host}:${config.port}${THREAD_ORCHESTRATION_API_PATH}`;
  const sourceMessageId = `mcp-source:${createHash("sha256")
    .update(input.providerSessionId || threadId)
    .digest("hex")}`;
  const offerPeers = peerToolsOfferedTo(threadId);
  const pending = new Map<string, AbortController>();
  let closed = false;
  async function execute(frame: Frame, signal: AbortSignal) {
    const request = identifier(frame.toolName) && ohMyPiRequests.get(frame.toolName);
    if (
      !request ||
      (!offerPeers && isPeerToolName(frame.toolName)) ||
      !identifier(frame.toolCallId) ||
      !record(frame.arguments)
    )
      throw new Error("Invalid host tool call.");
    const body = request(frame.arguments, {
      threadId,
      invocationId: frame.toolCallId,
      sourceMessageId,
    });
    send({
      type: "host_tool_update",
      id: frame.id,
      partialResult: content(`Running ${frame.toolName}…`),
    });
    const response = await fetch(url, {
      method: "POST",
      redirect: "error",
      signal,
      headers: { "content-type": "application/json", "x-bigbud-thread-tool-token": token },
      body: JSON.stringify(body),
    });
    const payload: unknown = await response.json();
    if (!response.ok || !record(payload) || payload.ok === false)
      throw new Error(
        record(payload) && typeof payload.message === "string"
          ? payload.message
          : `Thread tool failed with status ${response.status}.`,
      );
    const value = payload.result ?? payload;
    if (
      (body.action === "browser" || body.action === "computer_use") &&
      record(value) &&
      record(value.screenshot)
    ) {
      const { dataBase64, mimeType, ...rest } = value.screenshot;
      if (
        typeof dataBase64 === "string" &&
        typeof mimeType === "string" &&
        mimeType.startsWith("image/")
      ) {
        return {
          content: [
            { type: "text", text: JSON.stringify({ ...value, screenshot: { ...rest, mimeType } }) },
            { type: "image", data: dataBase64, mimeType },
          ],
        };
      }
    }
    return content(JSON.stringify(value));
  }
  return {
    tools: offerPeers ? ohMyPiTools : ohMyPiTools.filter((tool) => !isPeerToolName(tool.name)),
    async handleFrame(frame) {
      if (closed || !record(frame)) return;
      if (frame.type === "host_tool_cancel" && identifier(frame.targetId)) {
        pending.get(frame.targetId)?.abort();
        return;
      }
      const { id } = frame;
      if (frame.type !== "host_tool_call" || !identifier(id) || pending.has(id)) return;
      const controller = new AbortController();
      pending.set(id, controller);
      let result: Frame;
      try {
        result = { result: await execute(frame, controller.signal) };
      } catch (error) {
        result = {
          isError: true,
          result: content(error instanceof Error ? error.message : "Host tool failed."),
        };
      } finally {
        pending.delete(id);
      }
      if (!closed && !controller.signal.aborted) send({ type: "host_tool_result", id, ...result });
    },
    async cleanup() {
      closed = true;
      for (const call of pending.values()) call.abort();
      pending.clear();
      await deleteThreadOrchestrationToolAuth({ stateDir, threadId, token });
    },
  };
}
