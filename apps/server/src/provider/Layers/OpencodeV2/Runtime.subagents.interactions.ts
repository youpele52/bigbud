/**
 * Approvals and questions from OpenCode V2 subagents observed in local Full access.
 *
 * Shown in the parent thread labelled with the subagent, through the same mapping as qualified
 * family children (`Runtime.child.interactions.ts`). A child is eligible only when the observer's
 * parent-scoped read confirmed its parent, project and directory, and either this parent's native
 * history launched it without a report yet, or local Full access allows subagents and it is
 * running. Each reply re-reads the child and confirms the same parent, project and directory.
 *
 * @module OpencodeV2Runtime.subagents.interactions
 */
import type { SessionActive, SessionInfo } from "@opencode/client";
import type { ProviderApprovalDecision, ProviderUserInputAnswers } from "@bigbud/contracts";
import { boundSubagentText } from "@bigbud/shared/providerSubagents";
import type { OpencodeV2Runtime } from "./Runtime.ts";
import type { V2RuntimeSession } from "./Runtime.types.ts";
import { v2Request } from "./Client.ts";
import { decodeV2NativeSession } from "./Runtime.session.decode.ts";
import {
  v2FamilyInteractionState,
  type V2FamilyInteractionTarget,
} from "./Runtime.family.interactions.state.ts";
import { replyV2ChildTarget, syncV2ChildInteractions } from "./Runtime.child.interactions.ts";
import { pendingV2Subagents } from "./Runtime.providerTurns.ts";
import { v2AllowsNativeSubagents } from "./Runtime.subagents.policy.ts";
import { v2SubagentTaskId } from "./Runtime.subagents.map.ts";

const PREFIX = "bbv2-sub";

function label(owner: V2RuntimeSession, child: SessionInfo) {
  return {
    id: child.id,
    agent: boundSubagentText(child.agent, "subject") ?? "subagent",
    description: boundSubagentText(child.title, "progressSummary") ?? "Subagent",
    taskId: v2SubagentTaskId(owner.threadId, owner.epoch, child.id),
  };
}

/** Same parent, project and directory as the observer's read, re-read before every reply. */
function belongsToOwner(owner: V2RuntimeSession, child: SessionInfo) {
  return (
    child.parentID === owner.native.id &&
    !child.fork &&
    child.projectID === owner.native.projectID &&
    child.location.directory === owner.native.location.directory
  );
}

/** Mirror eligible children's open requests into the parent; never fails the observer. */
export async function syncV2SubagentInteractions(
  runtime: OpencodeV2Runtime,
  owner: V2RuntimeSession,
  children: readonly SessionInfo[],
  active: Readonly<Record<string, SessionActive>>,
  validate: () => void,
) {
  const pending = pendingV2Subagents(owner);
  const allowed = v2AllowsNativeSubagents(owner);
  const retained = [...v2FamilyInteractionState(owner).targets.values()];
  for (const child of children) {
    if (owner.family?.child(child.id) || !belongsToOwner(owner, child)) continue;
    const shown = retained.some((target) => target.view.native.id === child.id);
    if (!pending.has(child.id) && !(allowed && active[child.id]) && !shown) continue;
    await syncV2ChildInteractions(
      runtime,
      owner,
      {
        ...label(owner, child),
        native: child,
        generation: 0,
        prefix: PREFIX,
        current: () => !owner.stopped,
      },
      validate,
    );
  }
}

/** Answer a subagent request shown in the parent, after confirming the child still belongs to it. */
export async function replyV2SubagentInteraction(
  runtime: OpencodeV2Runtime,
  owner: V2RuntimeSession,
  id: string,
  reply: ProviderApprovalDecision | ProviderUserInputAnswers,
  expectedKind: V2FamilyInteractionTarget["kind"],
) {
  const target = v2FamilyInteractionState(owner).targets.get(id);
  if (!id.startsWith(`${PREFIX}:`) || !target || target.kind !== expectedKind)
    throw new Error("V2 stale/unknown subagent request.");
  const childId = target.view.native.id;
  await replyV2ChildTarget(runtime, owner, id, target, label(owner, target.view.native), reply, {
    assertCurrent: () => {
      if (owner.stopped || owner.family?.child(childId))
        throw new Error("V2 subagent request ownership lost.");
    },
    verify: async () => {
      const native = decodeV2NativeSession(
        await v2Request("subagent session.get", (signal) =>
          owner.lease.process.client.session.get({ sessionID: childId }, { signal }),
        ),
      );
      if (native.id !== childId || !belongsToOwner(owner, native))
        throw new Error("V2 subagent request no longer belongs to this thread.");
    },
  });
}
