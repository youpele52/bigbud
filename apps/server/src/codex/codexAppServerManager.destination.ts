import { matchesIsolatedHome } from "./codexAppServerManager.isolation.home.ts";
import {
  isolatedLifetime,
  isolatedRemoteHome,
  qualifiedCodexSession,
} from "./codexAppServerManager.isolation.ts";
import type { ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import { isLocalExecutionTarget } from "../executionTargets.ts";
import { readString } from "./codexAppServerManager.protocol.ts";
import type { CodexSessionContext } from "./codexAppServerManager.types.ts";

interface DestinationKey {
  readonly backendId: string;
  readonly threadId: ThreadId;
  readonly sessionEpoch: number;
  readonly orchestrationTurnId: string;
  readonly grantRevision: number;
}

export interface CodexDestinationAdmission extends DestinationKey {
  readonly native: { readonly nativeThreadId: string; readonly nativeTurnId: string } | undefined;
  readonly signal: AbortSignal;
  readonly revoke: () => void;
}

interface Binding {
  readonly admission: CodexDestinationAdmission;
  readonly nativeThreadId: string;
  startedTurnId?: string;
}

// Neither JSON nor a copy of the key can stand in for the server-issued object.
const acknowledged = new WeakMap<CodexDestinationAdmission, CodexDestinationAdmission["native"]>();
const pending = new WeakMap<CodexDestinationAdmission, AbortSignal | undefined>();
const bindings = new WeakMap<CodexSessionContext, Binding>();

/** Only after authenticated task validation. Never restore this from a resume cursor. */
export function createCodexDestinationAdmission(key: DestinationKey): CodexDestinationAdmission {
  if (
    !key.backendId.trim() ||
    !key.threadId.trim() ||
    !key.orchestrationTurnId.trim() ||
    !Number.isSafeInteger(key.sessionEpoch) ||
    key.sessionEpoch < 0 ||
    !Number.isSafeInteger(key.grantRevision) ||
    key.grantRevision < 0
  ) {
    throw new Error("Invalid Codex destination admission.");
  }
  // Recovery may reuse an epoch, but never the process lifetime. Pending handles
  // must be fenced even before turn/start has had a chance to register a binding.
  const lifetime = isolatedLifetime(qualifiedCodexSession(key.threadId, key.sessionEpoch));
  const controller = new AbortController();
  const admission: CodexDestinationAdmission = Object.freeze({
    ...key,
    get native() {
      return acknowledged.get(admission);
    },
    signal: lifetime ? AbortSignal.any([controller.signal, lifetime]) : controller.signal,
    revoke: () => controller.abort(),
  });
  pending.set(admission, lifetime);
  return admission;
}

export function retireCodexDestination(context: CodexSessionContext): void {
  const binding = bindings.get(context);
  bindings.delete(context);
  binding?.admission.revoke();
}

export function beginCodexDestination(
  context: CodexSessionContext,
  nativeThreadId: string,
  admission: CodexDestinationAdmission | undefined,
): void {
  const { session } = context;
  if (
    admission &&
    (pending.get(admission) !== isolatedLifetime(context) ||
      !pending.delete(admission) ||
      admission.signal.aborted ||
      context.stopping ||
      session.threadId !== admission.threadId ||
      session.sessionEpoch !== admission.sessionEpoch ||
      session.runtimeMode !== "approval-required" ||
      qualifiedCodexSession(session.threadId, admission.sessionEpoch) !== context ||
      !isLocalExecutionTarget(
        session.providerRuntimeExecutionTargetId ?? session.executionTargetId,
      ) ||
      !matchesIsolatedHome(session, isolatedRemoteHome(context)))
  ) {
    throw new Error("Codex destination admission unavailable for this session.");
  }
  retireCodexDestination(context);
  if (admission) bindings.set(context, { admission, nativeThreadId });
}

export function settleCodexDestination(
  context: CodexSessionContext,
  admission: CodexDestinationAdmission | undefined,
  nativeTurnId?: string,
): void {
  const binding = bindings.get(context);
  if (!admission || !binding || binding.admission !== admission || admission.native) return;
  if (
    !nativeTurnId?.trim() ||
    (binding.startedTurnId && binding.startedTurnId !== nativeTurnId) ||
    context.completedTurnId === nativeTurnId ||
    admission.signal.aborted
  ) {
    retireCodexDestination(context);
    return;
  }
  acknowledged.set(
    admission,
    Object.freeze({ nativeThreadId: binding.nativeThreadId, nativeTurnId }),
  );
}

export function observeCodexDestinationTurn(
  context: CodexSessionContext,
  method: string,
  turnId?: string,
): void {
  const binding = bindings.get(context);
  if (!binding) return;
  const expected = binding.admission.native?.nativeTurnId ?? binding.startedTurnId;
  if (
    method === "turn/completed" ||
    method === "turn/aborted" ||
    (method === "turn/started" && (!turnId || (expected && expected !== turnId)))
  ) {
    retireCodexDestination(context);
  } else if (method === "turn/started" && turnId) {
    binding.startedTurnId = turnId;
  }
}

/** Use only explicit top-level wire IDs, never the child-to-parent event route. */
export function matchCodexDestination(
  context: CodexSessionContext,
  params: unknown,
  isCurrent?: () => boolean,
): CodexDestinationAdmission | undefined {
  const binding = bindings.get(context);
  if (!binding?.admission.native || !isCurrent?.()) return;
  const { admission } = binding;
  const { nativeThreadId, nativeTurnId } = binding.admission.native;
  const { session } = context;
  if (
    context.stopping ||
    admission.signal.aborted ||
    qualifiedCodexSession(session.threadId, admission.sessionEpoch) !== context ||
    session.status !== "running" ||
    session.threadId !== admission.threadId ||
    session.sessionEpoch !== admission.sessionEpoch ||
    session.activeTurnId !== nativeTurnId ||
    readString(session.resumeCursor, "threadId") !== nativeThreadId ||
    readString(params, "threadId") !== nativeThreadId ||
    readString(params, "turnId") !== nativeTurnId
  )
    return;
  return admission;
}
