import type { SessionInfo } from "@opencode/client";
import { v2Request, type OpencodeV2Client } from "./Client.ts";
import { currentV2RequestContext, runV2RequestContext } from "./Client.guard.ts";

/**
 * Disposable auxiliary work (voice summaries and dictation cleanup) has no durable replay
 * accounting: once the caller gives up, the result is worthless and the session only holds
 * private text and shared capacity. Such sessions are interrupted and removed instead of being
 * retained as unresolved evidence.
 */
export const V2_DISPOSABLE_METADATA = "bigbud_disposable";
/** Room for interrupt, read-back and removal after the caller's own signal has fired. */
export const V2_DISPOSE_TIMEOUT_MS = 5_000;
/** No disposable request outlives this; older ones were left by a crash or failed removal. */
export const V2_DISPOSABLE_STALE_MS = 10 * 60_000;

export const isV2DisposableSession = (session: SessionInfo) =>
  session.metadata?.[V2_DISPOSABLE_METADATA] === "true";

/**
 * Run cleanup requests on a fresh deadline: the caller's aborted signal would fail them.
 * Consent and transport authority still come from the captured request context.
 */
export function runV2DisposableCleanup<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const signal = AbortSignal.timeout(V2_DISPOSE_TIMEOUT_MS);
  const context = currentV2RequestContext();
  return context
    ? runV2RequestContext({ ...context, operationSignal: signal }, () => run(signal))
    : run(signal);
}

/** Interrupt (best effort), prove ownership by reading back, then remove one owned session. */
export async function removeV2DisposableSession(input: {
  readonly client: OpencodeV2Client;
  readonly sessionID: string;
  readonly verify: (session: SessionInfo) => void;
  readonly signal: AbortSignal;
}) {
  const { client, sessionID, signal } = input;
  await v2Request(
    "auxiliary disposable.interrupt",
    (abort) => client.session.interrupt({ sessionID, resume: false }, { signal: abort }),
    { signal },
  ).catch(() => undefined);
  input.verify(
    await v2Request(
      "auxiliary disposable.verify",
      (abort) => client.session.get({ sessionID }, { signal: abort }),
      { signal },
    ),
  );
  await v2Request(
    "auxiliary disposable.remove",
    (abort) => client.session.remove({ sessionID }, { signal: abort }),
    { signal },
  );
}

/** Static provenance shared by every bigbud disposable session on this storage. */
export function verifyStaleV2DisposableSession(
  session: SessionInfo,
  storageIdentity: string,
  permissions: unknown,
) {
  if (
    session.parentID ||
    session.fork ||
    !isV2DisposableSession(session) ||
    session.metadata?.bigbud_provider !== "opencodeV2" ||
    session.metadata.bigbud_workload !== "text-generation" ||
    session.metadata.bigbud_storage !== storageIdentity ||
    JSON.stringify(session.permissions) !== JSON.stringify(permissions)
  )
    throw new Error("V2 stale disposable session provenance rejected; history retained.");
}
