import { isDeepStrictEqual } from "node:util";
import type { PermissionHandler, SessionEvent, ToolInvocation } from "@microsoft/copilot-sdk";
import type { ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import {
  dispatchCodexDestination,
  isolatedCodexSpecs,
} from "../../../orchestration-tools/codexThreadDynamicTools.destination.ts";
import type { WorkspaceTurnValue } from "../../../workspace-access/WorkspaceTurn.ts";
import type { IsolatedCopilotRuntime } from "./Adapter.destination.ts";

interface Call {
  readonly name: string;
  readonly args: unknown;
  state: "requested" | "started" | "approved" | "used";
}

const uuid = (id: unknown): id is string =>
  typeof id === "string" && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/iu.test(id);
const denied = { resultType: "denied", textResultForLlm: "Destination operation denied." } as const;
/** SDK v2 typings dropped the per-event `parentToolCallId`; a runtime that still sends it marks a
 * nested (sub-agent) event, which the fence refuses alongside the envelope `agentId` check. */
const nested = (data: object) =>
  (data as { parentToolCallId?: unknown }).parentToolCallId !== undefined;

/** A single SDK session carries exactly one send. user.message.messageId is optional
 * (protocol 3 on 1.0.69 omitted it), so require a successful send ACK, exact prompt,
 * and matching root interaction across the user event and every assistant step.
 * Do not substitute event.id or step-local turnId for the root interaction ID. */
export function copilotTurnFence(input: {
  readonly sessionId: string;
  readonly threadId: ThreadId;
  readonly prompt: string;
  readonly model: string;
  readonly runtime: IsolatedCopilotRuntime;
  readonly workspace: WorkspaceTurnValue | null;
  readonly current: () => boolean;
}) {
  const { workspace, sessionId } = input;
  const specs = workspace
    ? isolatedCodexSpecs().filter((spec) => spec.name.startsWith("destination_"))
    : [];
  const pending = new Map<string, Call>();
  const seen = new Set<string>();
  // SDK permission RPCs and session notifications travel on separate queues.
  // Wait within one acknowledged root step for *both* declaration and start;
  // never infer either event from the permission request itself.
  const awaitingStart = new Map<string, (started: boolean) => void>();
  function clearStep() {
    for (const settle of awaitingStart.values()) settle(false);
    pending.clear();
  }
  let ack: string | undefined;
  let interaction: string | undefined;
  // The event the first turn_start must follow: the user event, or its one system.message.
  let rootParent: string | undefined;
  let systemSeen = false;
  let step: string | undefined;
  let bound = false;
  let closed = false;
  function retire() {
    if (closed) return;
    closed = true;
    clearStep();
    workspace?.admission.revoke();
  }
  function reject(): never {
    retire();
    throw new Error("Unverified Copilot root interaction.");
  }
  function active() {
    return !closed && input.current() && !workspace?.admission.signal.aborted;
  }
  function acknowledge(id: string) {
    if (!active() || ack || !uuid(id) || !uuid(sessionId)) reject();
    ack = id;
  }
  function observe(event: SessionEvent) {
    // SDK v2 attributes sub-agent events through the envelope's agentId; `nested` still refuses
    // an untyped parentToolCallId on assistant.message and tool.execution_start.
    if (!active() || event.agentId !== undefined || event.type.startsWith("subagent.")) reject();
    switch (event.type) {
      case "user.message": {
        const data = event.data;
        if (
          !ack ||
          interaction ||
          !uuid(event.id) ||
          !uuid(data.interactionId) ||
          data.content !== input.prompt ||
          data.source ||
          data.isAutopilotContinuation ||
          (data.messageId !== undefined && data.messageId !== ack)
        )
          reject();
        rootParent = event.id;
        interaction = data.interactionId;
        break;
      }
      case "system.message":
        // 1.0.129 records the system prompt between the user event and the first step. Follow
        // that single direct link; any other parent leaves turn_start refused below.
        if (
          interaction &&
          !bound &&
          !systemSeen &&
          uuid(event.id) &&
          event.parentId === rootParent
        ) {
          systemSeen = true;
          rootParent = event.id;
        }
        break;
      case "assistant.turn_start": {
        const data = event.data;
        if (
          !ack ||
          !interaction ||
          data.interactionId !== interaction ||
          data.parentToolCallId !== undefined ||
          !data.turnId ||
          step !== undefined ||
          (data.model && data.model !== input.model)
        )
          reject();
        if (!bound) {
          if (event.parentId !== rootParent) reject();
          const native = { nativeThreadId: sessionId, nativeTurnId: interaction };
          if (
            workspace &&
            (!input.runtime.bind(workspace.admission, native) ||
              workspace.admission.native?.nativeThreadId !== sessionId ||
              workspace.admission.native.nativeTurnId !== interaction)
          )
            reject();
          bound = true;
        }
        step = data.turnId;
        break;
      }
      case "assistant.message": {
        const data = event.data;
        if (
          !bound ||
          !step ||
          data.turnId !== step ||
          data.interactionId !== interaction ||
          nested(data) ||
          (data.originatingMessageId !== undefined && data.originatingMessageId !== ack)
        )
          reject();
        for (const call of data.toolRequests ?? []) {
          if (
            !call.toolCallId?.trim() ||
            call.toolCallId.length > 256 ||
            seen.has(call.toolCallId) ||
            seen.size >= 256 ||
            call.caller ||
            call.mcpServerName ||
            call.mcpToolName ||
            !specs.some((spec) => spec.name === call.name)
          )
            reject();
          seen.add(call.toolCallId);
          pending.set(call.toolCallId, {
            name: call.name,
            args: call.arguments,
            state: "requested",
          });
        }
        break;
      }
      case "tool.execution_start": {
        const data = event.data;
        const call = pending.get(data.toolCallId);
        if (
          !step ||
          data.turnId !== step ||
          nested(data) ||
          data.mcpServerName ||
          data.mcpToolName ||
          data.shellToolInfo ||
          !call ||
          call.state !== "requested" ||
          call.name !== data.toolName ||
          !isDeepStrictEqual(data.arguments, call.args)
        )
          reject();
        call.state = "started";
        awaitingStart.get(data.toolCallId)?.(true);
        break;
      }
      case "tool.execution_complete":
        awaitingStart.get(event.data.toolCallId)?.(false);
        pending.delete(event.data.toolCallId);
        break;
      case "assistant.turn_end":
        if (!step || event.data.turnId !== step || event.data.parentToolCallId !== undefined)
          reject();
        clearStep();
        step = undefined;
        break;
      case "session.idle":
        if (!bound) reject();
        break;
    }
  }
  const permission: PermissionHandler = (request, source) => {
    if (
      !active() ||
      !bound ||
      source.sessionId !== sessionId ||
      request.kind !== "custom-tool" ||
      request.managedApprovalRequired ||
      (source.promptRequest &&
        "managedApprovalRequired" in source.promptRequest &&
        source.promptRequest.managedApprovalRequired) ||
      !request.toolCallId
    )
      return { kind: "reject" };
    const id = request.toolCallId;
    if (
      !step ||
      !id.trim() ||
      id.length > 256 ||
      !specs.some((spec) => spec.name === request.toolName) ||
      awaitingStart.has(id)
    )
      return { kind: "reject" };
    const expectedStep = step;
    const { toolName, args } = request;
    function decide() {
      const call = pending.get(id);
      if (
        !active() ||
        step !== expectedStep ||
        !call ||
        call.state !== "started" ||
        call.name !== toolName ||
        !isDeepStrictEqual(call.args, args)
      )
        return { kind: "reject" } as const;
      call.state = "approved";
      return { kind: "approve-once" } as const;
    }
    const current = pending.get(id);
    if (current && current.state !== "requested") return decide();
    if ((!current && seen.has(id)) || awaitingStart.size >= 32) return { kind: "reject" };
    return new Promise<ReturnType<typeof decide>>((resolve) => {
      const timer = setTimeout(() => settle(false), 1500);
      const settle = (started: boolean) => {
        clearTimeout(timer);
        awaitingStart.delete(id);
        resolve(started ? decide() : { kind: "reject" });
      };
      awaitingStart.set(id, settle);
    });
  };
  async function invoke(name: string, args: unknown, ctx: ToolInvocation) {
    const call = pending.get(ctx.toolCallId);
    if (
      !active() ||
      !bound ||
      !workspace ||
      ctx.agentId !== undefined ||
      ctx.sessionId !== sessionId ||
      !uuid(ctx.requestId) ||
      ctx.signal?.aborted ||
      !call ||
      call.state !== "approved" ||
      call.name !== name ||
      ctx.toolName !== name ||
      !isDeepStrictEqual(call.args, args) ||
      !isDeepStrictEqual(ctx.arguments, args)
    )
      return denied;
    call.state = "used";
    ctx.signal?.addEventListener("abort", retire, { once: true });
    try {
      const spec = specs.find((candidate) => candidate.name === name);
      if (!spec?.namespace) return denied;
      const result = await dispatchCodexDestination(
        input.threadId,
        {
          namespace: spec.namespace,
          tool: name,
          arguments: args,
          requestId: ctx.toolCallId,
          destinationAdmission: workspace.admission,
        },
        workspace.dispatch,
      );
      if (!active() || ctx.signal?.aborted || pending.get(ctx.toolCallId) !== call) return denied;
      const text = result.contentItems
        .map((item) => (item.type === "inputText" ? item.text : ""))
        .join("\n");
      return result.success ? text : { resultType: "failure" as const, textResultForLlm: text };
    } catch {
      return denied;
    } finally {
      ctx.signal?.removeEventListener("abort", retire);
    }
  }
  return { acknowledge, observe, permission, invoke, retire, specs };
}
