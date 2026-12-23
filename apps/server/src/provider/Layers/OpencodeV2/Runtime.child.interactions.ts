/**
 * Shared mapping of a native child session's approvals and questions into its parent thread.
 *
 * Used by qualified family children (`Runtime.family.interactions.ts`) and by subagents observed
 * in local Full access (`Runtime.subagents.interactions.ts`). Each request is shown labelled with
 * the subagent, under a collision-safe opaque ID bound to the child's task, the owner epoch and
 * generations, and the exact displayed intent. Replies recheck that intent before dispatch.
 *
 * @module OpencodeV2Runtime.child.interactions
 */
import { createHash } from "node:crypto";
import type { SessionInfo } from "@opencode/client";
import { EventId, RuntimeRequestId } from "@bigbud/contracts/core/baseSchemas";
import type {
  ProviderRuntimeEvent,
  ProviderApprovalDecision,
  ProviderUserInputAnswers,
} from "@bigbud/contracts";
import type { OpencodeV2Runtime } from "./Runtime.ts";
import type { V2RuntimeSession } from "./Runtime.types.ts";
import { pendingV2Interactions, replyV2Permission, replyV2Form } from "./Runtime.interactions.ts";
import { v2ReplyGuard } from "./Runtime.replies.ts";
import { installV2UnsupportedFormCanceller } from "./Runtime.forms.unsupported.ts";
import { v2Request } from "./Client.ts";
import { v2PermissionFingerprint } from "./Runtime.approvalIntent.ts";
import { formQuestions } from "./Runtime.forms.ts";
import {
  v2FamilyInteractionState,
  type V2FamilyInteractionTarget,
} from "./Runtime.family.interactions.state.ts";

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export interface V2ChildLabel {
  readonly id: string;
  readonly agent: string;
  readonly description: string;
  readonly taskId: string;
}

export interface V2ChildInteractionSource extends V2ChildLabel {
  /** The child's verified native session. */
  readonly native: SessionInfo;
  readonly generation: number;
  readonly prefix: "bbv2-child" | "bbv2-sub";
  /** Whether new requests from this child may still be shown. */
  readonly current: () => boolean;
}

function childView(runtime: OpencodeV2Runtime, owner: V2RuntimeSession, native: SessionInfo) {
  const retained = v2FamilyInteractionState(owner);
  let view = retained.views.get(native.id);
  if (view) return view;
  const { coding: _coding, ...nativeOwner } = owner;
  view = {
    ...nativeOwner,
    native,
    row: undefined,
    messages: new Map(),
    emitted: new Set(),
    pendingInteractions: new Map(),
  };
  retained.views.set(native.id, view);
  installV2UnsupportedFormCanceller(runtime, view, owner);
  const target = view;
  target.rejectUnsafePermission = (id) =>
    replyV2Permission(
      target,
      id,
      "decline",
      runtime.mutations,
      v2ReplyGuard(runtime.options, runtime.sessions, owner),
    );
  return view;
}

/** Show the child's open requests in the parent; close those that disappeared natively. */
export async function syncV2ChildInteractions(
  runtime: OpencodeV2Runtime,
  owner: V2RuntimeSession,
  child: V2ChildInteractionSource,
  validate: () => void,
) {
  const retained = v2FamilyInteractionState(owner);
  const view = childView(runtime, owner, child.native);
  const events = await pendingV2Interactions(view);
  validate();
  const present = new Set<string>();
  for (const event of events) {
    if (!event.requestId) continue;
    const rawId = event.requestId;
    const kind = event.type.startsWith("user-input") ? "form" : "permission";
    if (event.type !== "request.opened" && event.type !== "user-input.requested") continue;
    if (!child.current()) continue;
    let fingerprint: string;
    if (event.type === "request.opened") {
      if (!event.payload.executionIntent)
        throw new Error("V2 child approval intent is unavailable.");
      const intent = JSON.parse(event.payload.executionIntent.content) as { resources?: unknown };
      if (
        !Array.isArray(intent.resources) ||
        !intent.resources.length ||
        intent.resources.length > 128 ||
        intent.resources.some(
          (resource) => typeof resource !== "string" || !resource || resource.length > 4096,
        )
      ) {
        await view.rejectUnsafePermission?.(rawId);
        continue;
      }
      fingerprint = v2PermissionFingerprint(intent);
    } else {
      const form = await v2Request("owned child form.get", (signal) =>
        owner.lease.process.client.session.form.get(
          { sessionID: child.id, formID: rawId },
          { signal },
        ),
      );
      if (JSON.stringify(formQuestions(form)) !== JSON.stringify(event.payload.questions))
        throw new Error("V2 child form changed during discovery.");
      fingerprint = hash(form);
    }
    validate();
    const id = `${child.prefix}:${hash([child.taskId, owner.epoch, owner.lease.generation, child.generation, kind, rawId, fingerprint])}`;
    if (!retained.targets.has(id) && retained.targets.size >= 128)
      throw new Error("V2 family interaction capacity exceeded; Stop remains available.");
    present.add(id);
    const mapped = attributeV2ChildInteraction(event, id, child);
    await runtime.emit(owner, mapped, validate);
    retained.targets.set(id, {
      opened: mapped,
      view,
      rawId,
      kind,
      fingerprint,
      taskId: child.taskId,
      generation: child.generation,
    });
  }
  // Disappearance is cancellation of the exact observed request, not an invitation to answer another request with a reused ID.
  for (const [id, target] of retained.targets) {
    if (target.view !== view || present.has(id)) continue;
    const resolved = events.find(
      (event) =>
        event.requestId === target.rawId &&
        (event.type === "request.resolved" || event.type === "user-input.resolved"),
    );
    await runtime.emit(
      owner,
      attributeV2ChildInteraction(resolved ?? cancelledV2ChildTarget(owner, id, target), id, child),
      validate,
    );
    retained.targets.delete(id);
  }
}

/** Synthetic cancellation of a retained child request, in the parent thread. */
export function cancelledV2ChildTarget(
  owner: V2RuntimeSession,
  id: string,
  target: V2FamilyInteractionTarget,
  reason = "child-disappeared",
): ProviderRuntimeEvent {
  return {
    provider: "opencodeV2",
    threadId: owner.threadId,
    eventId: `v2:${reason}:${id}` as ProviderRuntimeEvent["eventId"],
    createdAt: new Date().toISOString(),
    sessionEpoch: owner.epoch,
    ...(target.kind === "permission"
      ? {
          type: "request.resolved",
          payload: {
            requestType:
              target.opened.type === "request.opened"
                ? target.opened.payload.requestType
                : "command_execution_approval",
            decision: "cancel",
          },
        }
      : { type: "user-input.resolved", payload: { answers: {} } }),
  } as ProviderRuntimeEvent;
}

export function attributeV2ChildInteraction(
  event: ProviderRuntimeEvent,
  id: string,
  child: V2ChildLabel,
): ProviderRuntimeEvent {
  const { agent, description } = child;
  // Child requests are not root turn liveness, even when the main turn is still open.
  const { turnId: _turn, ...nativeBase } = event;
  const base = { ...nativeBase, eventId: EventId.make(`${event.eventId}:${id}`) };
  const requestId = RuntimeRequestId.make(id);
  if (event.type === "request.opened")
    return {
      ...base,
      requestId,
      type: event.type,
      payload: {
        ...event.payload,
        detail: `[${agent}] ${description}: ${event.payload.detail ?? "Permission"}`.slice(0, 1024),
        args: {
          nativeSessionId: child.id,
          subagentTaskId: child.taskId,
          native: event.payload.args,
        },
      },
    };
  if (event.type === "user-input.requested")
    return {
      ...base,
      requestId,
      type: event.type,
      payload: {
        questions: event.payload.questions.map((question) => ({
          ...question,
          header: `[${agent}] ${question.header}`.slice(0, 128),
          question: `${description}\n${question.question}`.slice(0, 4096),
        })),
      },
    };
  return { ...base, requestId } as ProviderRuntimeEvent;
}

/** Answer a retained child request after rechecking ownership and the displayed intent. */
export async function replyV2ChildTarget(
  runtime: OpencodeV2Runtime,
  owner: V2RuntimeSession,
  id: string,
  target: V2FamilyInteractionTarget,
  child: V2ChildLabel,
  reply: ProviderApprovalDecision | ProviderUserInputAnswers,
  hooks: {
    /** Synchronous authority checks run before and after every awaited read. */
    readonly assertCurrent: () => void;
    /** Re-read the child and confirm it still belongs to this parent. */
    readonly verify: () => Promise<void>;
  },
) {
  const baseGuard = v2ReplyGuard(runtime.options, runtime.sessions, owner);
  const guard = async () => {
    hooks.assertCurrent();
    const validate = await baseGuard();
    await hooks.verify();
    const fresh =
      target.kind === "permission"
        ? v2PermissionFingerprint(
            await v2Request("owned child permission.get", (signal) =>
              owner.lease.process.client.permission.get(
                { sessionID: child.id, requestID: target.rawId },
                { signal },
              ),
            ),
          )
        : hash(
            await v2Request("owned child form.get", (signal) =>
              owner.lease.process.client.session.form.get(
                { sessionID: child.id, formID: target.rawId },
                { signal },
              ),
            ),
          );
    if (fresh !== target.fingerprint) throw new Error("V2 displayed child request intent changed.");
    const current = () => {
      hooks.assertCurrent();
      validate();
      if (v2FamilyInteractionState(owner).targets.get(id) !== target)
        throw new Error("V2 child request replaced.");
    };
    current();
    return current;
  };
  await guard();
  const event =
    target.kind === "permission"
      ? await replyV2Permission(
          target.view,
          target.rawId,
          reply as ProviderApprovalDecision,
          runtime.mutations,
          guard,
        )
      : await replyV2Form(
          target.view,
          target.rawId,
          reply as ProviderUserInputAnswers,
          runtime.mutations,
          guard,
        );
  await runtime.emit(owner, attributeV2ChildInteraction(event, id, child));
  v2FamilyInteractionState(owner).targets.delete(id);
  target.view.pendingInteractions?.delete(
    `${target.kind === "permission" ? "request.opened" : "user-input.requested"}:${target.rawId}`,
  );
}
