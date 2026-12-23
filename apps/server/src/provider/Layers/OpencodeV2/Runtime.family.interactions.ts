import { RuntimeRequestId } from "@bigbud/contracts/core/baseSchemas";
import type {
  ProviderRuntimeEvent,
  ProviderApprovalDecision,
  ProviderUserInputAnswers,
} from "@bigbud/contracts";
import type { OpencodeV2Runtime } from "./Runtime.ts";
import type { V2RuntimeSession } from "./Runtime.types.ts";
import { readV2OwnedChild } from "./Runtime.family.ts";
import {
  v2FamilyInteractionState,
  type V2FamilyInteractionTarget,
} from "./Runtime.family.interactions.state.ts";
import { replyV2ChildTarget, syncV2ChildInteractions } from "./Runtime.child.interactions.ts";

/** Child reads/replies reuse native interaction, consent and mutation quarantine code with the exact child target. */
export async function pendingV2FamilyInteractions(
  runtime: OpencodeV2Runtime,
  owner: V2RuntimeSession,
  validate: () => void,
) {
  if (!owner.family || owner.family.isFenced) return;
  const qualification = owner.familyQualification ?? runtime.options.nativeSubagents?.qualification;
  if (!qualification) return;
  qualification.assertCurrent();
  const family = owner.family;
  const retained = v2FamilyInteractionState(owner);
  for (const child of family.children) {
    if ((child.generation ?? 0) !== family.generation || child.state === "uncertain") continue;
    if (
      child.state === "terminal" &&
      ![...retained.targets.values()].some((target) => target.view.native.id === child.id)
    )
      continue;
    const native = await readV2OwnedChild(owner, child);
    validate();
    await syncV2ChildInteractions(
      runtime,
      owner,
      {
        id: child.id,
        agent: child.agent,
        description: child.description,
        taskId: child.taskId,
        native,
        generation: family.generation,
        prefix: "bbv2-child",
        current: () => family.child(child.id)?.state === "enrolled",
      },
      validate,
    );
  }
}

/** Invalidates UI reply authority at Stop without claiming native cancellation succeeded. */
export async function closeV2FamilyInteractions(
  runtime: OpencodeV2Runtime,
  owner: V2RuntimeSession,
) {
  for (const [id, target] of v2FamilyInteractionState(owner).targets) {
    const event: ProviderRuntimeEvent = {
      provider: "opencodeV2",
      threadId: owner.threadId,
      eventId: `v2:child-stop:${id}` as ProviderRuntimeEvent["eventId"],
      createdAt: new Date().toISOString(),
      sessionEpoch: owner.epoch,
      requestId: RuntimeRequestId.make(id),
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
    };
    await runtime.emit(owner, event);
    v2FamilyInteractionState(owner).targets.delete(id);
  }
}

/** Resolve a collision-safe opaque UI ID only in its current root/generation and recheck the originally displayed intent. */
export async function replyV2FamilyInteraction(
  runtime: OpencodeV2Runtime,
  owner: V2RuntimeSession,
  id: string,
  reply: ProviderApprovalDecision | ProviderUserInputAnswers,
  expectedKind: V2FamilyInteractionTarget["kind"],
) {
  const target = v2FamilyInteractionState(owner).targets.get(id);
  if (!target || target.kind !== expectedKind || !owner.family || owner.family.isFenced)
    throw new Error("V2 stale/unknown child request.");
  const child = owner.family.child(target.view.native.id);
  if (
    !child ||
    child.taskId !== target.taskId ||
    child.state !== "enrolled" ||
    (child.generation ?? 0) !== owner.family.generation ||
    target.generation !== owner.family.generation
  )
    throw new Error("V2 child reply ownership lost.");
  const qualification = () => {
    const current = owner.familyQualification ?? runtime.options.nativeSubagents?.qualification;
    if (!current) throw new Error("V2 child reply policy qualification unavailable.");
    current.assertCurrent();
  };
  const generation = target.generation;
  await replyV2ChildTarget(runtime, owner, id, target, child, reply, {
    assertCurrent: () => {
      qualification();
      owner.family!.assertSpawn(generation);
    },
    verify: async () => {
      await readV2OwnedChild(owner, child);
    },
  });
}
