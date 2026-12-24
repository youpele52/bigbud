import {
  isolatedEndpointVariables,
  WorkspaceIsolationSelection,
} from "./WorkspaceIsolationSelection.ts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { createCodexDestinationAdmission } from "../codex/codexAppServerManager.destination.ts";
import {
  ClaudeDestinationRuntime,
  pinClaudeWorkerParent,
  isClaudeDestinationSessionQualified,
  isIsolatedClaudeCursor,
} from "../provider/Layers/Claude/Adapter.destination.ts";
import {
  CopilotDestinationRuntime,
  pinCopilotWorkerParent,
  isCopilotDestinationSessionQualified,
  isIsolatedCopilotCursor,
} from "../provider/Layers/Copilot/Adapter.destination.ts";
import {
  PiDestinationRuntime,
  pinPiWorkerParent,
  isPiDestinationSessionQualified,
  isIsolatedPiCursor,
} from "../provider/Layers/Pi/Adapter.destination.ts";
import {
  CodexDestinationRuntime,
  isIsolatedCursor,
} from "../provider/Layers/Codex/Adapter.destination.ts";

export type AdmissionFactory = typeof createCodexDestinationAdmission;
type Admission = ReturnType<AdmissionFactory>;
type Native = NonNullable<Admission["native"]>;
type Provider = "claudeAgent" | "copilot" | "pi";

// One row per private (non-Codex) runtime. Host opt-in variables are read only
// on the server; the renderer can never supply a thread or an endpoint. Call the
// imported bindings lazily so the live session registry is always consulted.
type Pin = (threadId: string, epoch: number, endpoint: string) => () => boolean;
const providers = {
  claudeAgent: {
    threadVariable: "BIGBUD_ISOLATED_CLAUDE_THREAD_ID",
    cursor: (cursor: unknown) => isIsolatedClaudeCursor(cursor),
    qualified: (id: string, epoch: number) => isClaudeDestinationSessionQualified(id, epoch),
    pin: ((...args) => pinClaudeWorkerParent(...args)) as Pin,
  },
  copilot: {
    threadVariable: "BIGBUD_ISOLATED_COPILOT_THREAD_ID",
    cursor: (cursor: unknown) => isIsolatedCopilotCursor(cursor),
    qualified: (id: string, epoch: number) => isCopilotDestinationSessionQualified(id, epoch),
    pin: ((...args) => pinCopilotWorkerParent(...args)) as Pin,
  },
  pi: {
    threadVariable: "BIGBUD_ISOLATED_PI_THREAD_ID",
    cursor: (cursor: unknown) => isIsolatedPiCursor(cursor),
    qualified: (id: string, epoch: number) => isPiDestinationSessionQualified(id, epoch),
    pin: ((...args) => pinPiWorkerParent(...args)) as Pin,
  },
} as const satisfies Record<Provider, unknown>;
const providerNames = Object.keys(providers) as Provider[];

export function privateProvider(cursor: unknown) {
  return providerNames.find((provider) => providers[provider].cursor(cursor));
}

export function privateConfig(id: string, env = process.env) {
  const matches = providerNames.filter((name) => env[providers[name].threadVariable] === id);
  if (!id || matches.length === 0) return null;
  if (matches.length > 1) return { provider: "conflict" as const, endpoint: "" };
  const provider = matches[0]!;
  return { provider, endpoint: env[isolatedEndpointVariables[provider]] ?? "" };
}

const desktopSelections = new WeakMap<object, typeof WorkspaceIsolationSelection.Service>();
const issuers = new WeakMap<object, ReturnType<typeof privateRuntime>>();

// One capability issuer per reactor attempt. No native session can consume an
// admission issued to another attempt, even after recovery at the same epoch.
export function privateRuntime(
  provider: Provider,
  threadId: string,
  endpoint: string,
  selection?: typeof WorkspaceIsolationSelection.Service,
) {
  const pending = new WeakSet<Admission>();
  const { qualified } = providers[provider];
  let delegated = false;
  let issued: Admission | undefined;
  let native: Native | undefined;
  const issue: AdmissionFactory = (key) => {
    if (
      process.env.BIGBUD_DISABLE_WORKSPACE_ACCESS === "1" ||
      selection?.disabled ||
      issued ||
      delegated ||
      key.threadId !== threadId ||
      !qualified(threadId, key.sessionEpoch) ||
      !key.backendId.trim() ||
      !key.orchestrationTurnId.trim() ||
      !Number.isSafeInteger(key.grantRevision) ||
      key.grantRevision < 0 ||
      !Number.isSafeInteger(key.sessionEpoch) ||
      key.sessionEpoch < 0
    )
      throw new Error("Unqualified private workspace turn");
    const controller = new AbortController();
    issued = Object.freeze({
      ...key,
      get native() {
        return native;
      },
      signal: controller.signal,
      revoke: () => controller.abort(),
    });
    pending.add(issued);
    return issued;
  };
  function bind(token: Admission, pair: Native) {
    if (
      process.env.BIGBUD_DISABLE_WORKSPACE_ACCESS === "1" ||
      selection?.disabled ||
      !pending.delete(token) ||
      token !== issued ||
      token.signal.aborted ||
      !qualified(threadId, token.sessionEpoch) ||
      !pair.nativeThreadId.trim() ||
      !pair.nativeTurnId.trim()
    )
      return false;
    native = Object.freeze({ ...pair });
    return true;
  }
  // Only an explicit recipient assignment can consume this attempt instead of
  // a direct tool admission. Neither a draft nor an environment override opts in.
  function claimRecipient(epoch: number, recipientId: string) {
    if (issued || delegated || !selection || recipientId === threadId) return null;
    const targetEndpoint = selection.endpointFor("codex");
    const pinned = providers[provider].pin(threadId, epoch, endpoint);
    const current = () =>
      process.env.BIGBUD_DISABLE_WORKSPACE_ACCESS !== "1" &&
      pinned() &&
      selection.active(threadId) &&
      selection.providerFor(threadId) === provider &&
      selection.endpointFor(provider) === endpoint &&
      selection.confirmed(recipientId) &&
      selection.providerFor(recipientId) === "codex" &&
      selection.endpointFor("codex") === targetEndpoint;
    if (!targetEndpoint || !current()) return null;
    delegated = true;
    return { current, targetEndpoint };
  }
  const runtime = Object.freeze({
    provider,
    threadId,
    endpoint,
    issue,
    bind,
    qualified,
    claimRecipient,
  });
  issuers.set(runtime, runtime);
  if (selection) desktopSelections.set(runtime, selection);
  return runtime;
}

const scopedRuntimes = Effect.gen(function* () {
  const scoped = {
    claudeAgent: yield* ClaudeDestinationRuntime,
    copilot: yield* CopilotDestinationRuntime,
    pi: yield* PiDestinationRuntime,
  } satisfies Record<Provider, unknown>;
  return providerNames.flatMap((provider) =>
    scoped[provider] ? [{ provider, runtime: scoped[provider] }] : [],
  );
});

export const currentPrivateRuntime = Effect.gen(function* () {
  const scoped = yield* scopedRuntimes;
  if (scoped.length !== 1) return null;
  const { provider, runtime } = scoped[0]!;
  const issuer = issuers.get(runtime);
  return issuer?.provider === provider ? issuer : null;
});

// Check the durable fence before any adapter startup, including fresh restarts
// that intentionally drop ordinary resume cursors.
export const compatibleIsolation = Effect.fn("compatibleIsolation")(function* (
  threadId: string,
  provider: string,
  binding: { provider: string; resumeCursor?: unknown } | undefined,
) {
  const previous = privateProvider(binding?.resumeCursor);
  const config = privateConfig(threadId);
  const runtime = yield* currentPrivateRuntime;
  const service = Option.getOrUndefined(yield* Effect.serviceOption(WorkspaceIsolationSelection));
  const fence = service?.providerFor(threadId);
  const codex = yield* CodexDestinationRuntime;
  if (
    (process.env.BIGBUD_DISABLE_WORKSPACE_ACCESS === "1" || service?.disabled) &&
    (previous ||
      config ||
      runtime ||
      fence ||
      codex ||
      isIsolatedCursor(binding?.resumeCursor) ||
      process.env.BIGBUD_ISOLATED_CODEX_THREAD_ID === threadId)
  )
    return false;
  if (
    fence &&
    (fence !== provider ||
      (fence === "codex" ? codex?.threadId !== threadId : runtime?.threadId !== threadId))
  )
    return false;
  if (!runtime && (yield* scopedRuntimes).length > 0) return false;
  if (previous || config || runtime) {
    const selection = runtime && desktopSelections.get(runtime);
    const approved = config
      ? config.provider === provider && config.endpoint === runtime?.endpoint
      : runtime &&
        selection?.active(threadId) &&
        selection.providerFor(threadId) === provider &&
        selection.endpointFor(runtime.provider) === runtime.endpoint;
    return (
      !!runtime &&
      runtime.threadId === threadId &&
      runtime.provider === provider &&
      !!approved &&
      !codex &&
      (!binding || (previous === provider && binding.provider === provider))
    );
  }
  if (isIsolatedCursor(binding?.resumeCursor))
    return provider === "codex" && codex?.threadId === threadId;
  return true;
});
