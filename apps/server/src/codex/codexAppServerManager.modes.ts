import type { ProviderSession } from "@bigbud/contracts";
import { isIsolatedCodex } from "./codexAppServerManager.isolation.ts";
import type { CodexSessionContext } from "./codexAppServerManager.types.ts";

/** turn/start reads approval and sandbox policy from this session, not the initial handshake. */
export function reconcileCodexMode(
  context: CodexSessionContext | undefined,
  expected: ProviderSession,
  runtimeMode: ProviderSession["runtimeMode"],
) {
  if (
    !context ||
    context.stopping ||
    isIsolatedCodex(context) ||
    context.session.sessionEpoch !== expected.sessionEpoch ||
    context.session.runtimeMode !== expected.runtimeMode ||
    context.session.status !== "ready" ||
    context.session.activeTurnId ||
    context.pendingApprovals.size ||
    context.pendingUserInputs.size ||
    context.pendingToolCalls ||
    context.manualCompact ||
    context.collabReceiverTurns.size ||
    [...context.collabChildTurns.values()].some(Boolean)
  )
    return undefined;
  context.session = { ...context.session, runtimeMode, updatedAt: new Date().toISOString() };
  return context.session;
}
