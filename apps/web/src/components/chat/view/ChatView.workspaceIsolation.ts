import type { ThreadId } from "@bigbud/contracts/core/baseSchemas";
import type {
  WorkspaceAccessApi,
  WorkspaceIsolationProvider,
  WorkspaceIsolationState,
} from "@bigbud/contracts/server/rpc.workspaceAccess.ts";

// A client-side fence only. Neither storage nor a model/provider switch grants
// authority. Keep an ambiguous mutation blocked across a renderer reload.
interface Choice {
  provider: WorkspaceIsolationProvider;
  confirmed: boolean;
}
const subscribers = new Set<() => void>();
export function subscribeIsolation(listener: () => void) {
  subscribers.add(listener);
  return () => {
    subscribers.delete(listener);
  };
}
const desired = new Map<ThreadId, Choice>();
const pending = new Set<ThreadId>();
const sending = new Set<ThreadId>();
const key = (id: ThreadId) => `bigbud:workspace-isolation:${id}`;
export function isIsolationProvider(value: string): value is WorkspaceIsolationProvider {
  return value === "codex" || value === "claudeAgent" || value === "copilot" || value === "pi";
}
export function rememberIsolation(
  id: ThreadId,
  selected: boolean,
  provider: WorkspaceIsolationProvider = "codex",
  confirmed = true,
) {
  if (selected) desired.set(id, { provider, confirmed });
  else desired.delete(id);
  for (const notify of subscribers) notify();
  try {
    if (selected) sessionStorage.setItem(key(id), `${confirmed ? "" : "?"}${provider}`);
    else sessionStorage.removeItem(key(id));
  } catch {
    /* Storage may be disabled; memory still covers this window. */
  }
}
export function isolationChoice(id: ThreadId): Choice | undefined {
  const known = desired.get(id);
  if (known) return known;
  try {
    const stored = sessionStorage.getItem(key(id));
    if (!stored) return;
    const provider = stored === "1" ? "codex" : stored.replace(/^\?/u, "");
    if (isIsolationProvider(provider)) {
      const choice = { provider, confirmed: !stored.startsWith("?") };
      desired.set(id, choice);
      return choice;
    }
  } catch {
    /* No storage. */
  }
  return undefined;
}
export function wantsIsolation(id: ThreadId) {
  return !!isolationChoice(id);
}
export function isolationMatches(id: ThreadId, provider: string, eligible: boolean) {
  const choice = isolationChoice(id);
  return (
    !pending.has(id) && (!choice || (choice.confirmed && eligible && choice.provider === provider))
  );
}
export function markIsolationSaving(id: ThreadId, saving: boolean) {
  if (saving && (sending.has(id) || pending.has(id))) return false;
  if (saving) pending.add(id);
  else pending.delete(id);
  return true;
}
export function lockDraftIsolation(id: ThreadId) {
  if (pending.has(id) || sending.has(id)) return null;
  sending.add(id);
  return () => sending.delete(id);
}
export function isolationRequest(threadId: ThreadId, provider: WorkspaceIsolationProvider) {
  return provider === "codex" ? { threadId } : { threadId, provider };
}
export function matchesIsolationReply(
  result: WorkspaceIsolationState,
  provider: WorkspaceIsolationProvider,
) {
  // Legacy replies without a provider can only attest Codex.
  return result.available && (result.provider ?? "codex") === provider;
}
export async function verifyIsolationForFirstSend(
  id: ThreadId,
  sendId: ThreadId,
  eligible: boolean,
  api: WorkspaceAccessApi | undefined,
  provider: string = "codex",
) {
  if (!isolationMatches(id, provider, eligible)) return false;
  const choice = isolationChoice(id);
  if (!choice) return true;
  if (id !== sendId || !api?.selectIsolation) return false;
  try {
    const result = await api.selectIsolation({
      ...isolationRequest(id, choice.provider),
      selected: true,
    });
    return (
      matchesIsolationReply(result, choice.provider) &&
      result.selected &&
      !pending.has(id) &&
      isolationChoice(id) === choice
    );
  } catch {
    return false;
  }
}

// Display/session setup only: the backend independently verifies the live
// adapter, durable provider marker and original turn on every send.
export async function restoreIsolationChoice(
  id: ThreadId,
  provider: WorkspaceIsolationProvider,
  api: WorkspaceAccessApi | undefined,
) {
  if (!api?.isolation || wantsIsolation(id) || pending.has(id)) return;
  try {
    const reply = await api.isolation({ threadId: id, provider });
    if (
      reply.established &&
      reply.provider === provider &&
      reply.selected &&
      !wantsIsolation(id) &&
      !pending.has(id)
    )
      rememberIsolation(id, true, provider);
  } catch {
    /* Absence of private evidence never skips normal runtime setup. */
  }
}
