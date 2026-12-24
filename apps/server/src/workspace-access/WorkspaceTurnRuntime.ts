import { matchesIsolationEndpoint } from "./WorkspaceIsolationSelection.ts";
import { BUILT_IN_CHATS_PROJECT_ID } from "@bigbud/contracts/constants/project.constant.ts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { OrchestrationThread } from "@bigbud/contracts/orchestration/orchestration.thread.ts";
import type { ProviderSession } from "@bigbud/contracts/orchestration/provider.ts";
import type { MessageId } from "@bigbud/contracts/core/baseSchemas.ts";
import { ProviderValidationError } from "../provider/Errors.ts";
import {
  type IsolatedRuntime,
  CodexDestinationRuntime,
  isCodexDestinationSessionQualified,
  isIsolatedCursor,
} from "../provider/Layers/Codex/Adapter.destination.ts";
import { isRemoteAgentExecutionTarget } from "../remote-agent/remoteAgentTransport.ts";
import { matchesIsolatedHome } from "../codex/codexAppServerManager.isolation.home.ts";
import {
  currentPrivateRuntime,
  privateConfig,
  privateProvider,
  privateRuntime,
} from "./WorkspacePrivateRuntime.ts";
import { WorkspaceTurnCoordinator } from "./WorkspaceTurnCoordinator.ts";

// Host-level explicit opt-in. The endpoint is not a tool parameter or a setting
// received over a socket. Existing sessions are never moved onto this runtime.
export function isolatedThreadConfig(threadId: string, env: NodeJS.ProcessEnv = process.env) {
  if (!threadId || env.BIGBUD_ISOLATED_CODEX_THREAD_ID !== threadId) return null;
  return { threadId, endpoint: env.BIGBUD_ISOLATED_CODEX_RESPONSES_URL ?? "" };
}

export const readTurnCoordinator = Effect.map(
  Effect.serviceOption(WorkspaceTurnCoordinator),
  Option.getOrUndefined,
);

const denied = () =>
  new ProviderValidationError({
    operation: "ProviderCommandReactor.sendTurnForThread",
    issue:
      "This isolated thread requires a qualified local provider session and its configured loopback endpoint. No turn was sent.",
  });

export const prepareWorkspaceTurn = Effect.fn("prepareWorkspaceTurn")(function* (
  coordinator: typeof WorkspaceTurnCoordinator.Service | undefined,
  thread: OrchestrationThread,
  session: ProviderSession | undefined,
  epoch: number,
  requestId: MessageId | undefined,
) {
  const runtime = yield* CodexDestinationRuntime;
  const scoped = yield* currentPrivateRuntime;
  if (!runtime && !scoped && coordinator?.selection?.selected(thread.id)) return yield* denied();
  if (
    !runtime &&
    !scoped &&
    !privateProvider(session?.resumeCursor) &&
    !isIsolatedCursor(session?.resumeCursor)
  )
    return null;
  if (
    process.env.BIGBUD_DISABLE_WORKSPACE_ACCESS === "1" ||
    coordinator?.selection?.disabled ||
    !coordinator ||
    !session ||
    session.threadId !== thread.id ||
    session.sessionEpoch !== epoch ||
    session.runtimeMode !== "approval-required" ||
    (scoped
      ? runtime ||
        scoped.threadId !== thread.id ||
        scoped.provider !== session.provider ||
        privateProvider(session.resumeCursor) !== scoped.provider ||
        !scoped.qualified(thread.id, epoch) ||
        (session.providerRuntimeExecutionTargetId ?? session.executionTargetId ?? "local") !==
          "local" ||
        (session.workspaceExecutionTargetId ?? session.executionTargetId ?? "local") !== "local"
      : !runtime ||
        runtime.threadId !== thread.id ||
        session.provider !== "codex" ||
        !matchesIsolatedHome(session, runtime.remoteHome) ||
        !isCodexDestinationSessionQualified(thread.id, epoch))
  )
    return yield* denied();
  const pending = thread.pendingTurnStart;
  if (
    !requestId ||
    !pending ||
    pending.messageId !== requestId ||
    pending.requestedSequence === undefined
  )
    return yield* denied();
  return yield* coordinator.prepare({
    threadId: thread.id,
    messageId: requestId,
    sessionEpoch: epoch,
    sequence: pending.requestedSequence,
    ...(scoped ? { issue: scoped.issue } : {}),
    ...(runtime?.remoteHome ? { remoteHome: true } : {}),
  });
});

export const isolatedStart = Effect.fn("isolatedStart")(function* (
  thread: OrchestrationThread,
  provider: string,
  mode: string,
  coordinator?: typeof WorkspaceTurnCoordinator.Service,
): Effect.fn.Return<
  IsolatedRuntime | ReturnType<typeof privateRuntime> | null,
  ProviderValidationError
> {
  const selection = coordinator?.selection;
  const selected = selection?.providerFor(thread.id);
  const configured = isolatedThreadConfig(thread.id);
  const override = privateConfig(thread.id);
  const active = selection?.active(thread.id) === true;
  const live =
    !!thread.session &&
    isCodexDestinationSessionQualified(thread.id, thread.session.sessionEpoch ?? 0);
  // An isolated provider cursor is a restriction, never a grant. Read it even
  // after restart, when no in-memory activated selection remains.
  const binding =
    coordinator?.directory && (override || selected || thread.session)
      ? Option.getOrUndefined(
          yield* coordinator.directory.getBinding(thread.id).pipe(Effect.mapError(denied)),
        )
      : undefined;
  const previous = privateProvider(binding?.resumeCursor);
  const recover = binding?.provider === "codex" && isIsolatedCursor(binding.resumeCursor);
  const desktop = selected ?? previous;
  if (selected && (selected !== provider || (previous && selected !== previous)))
    return yield* denied();
  const config =
    configured ??
    (selected === "codex" || recover || live
      ? { threadId: thread.id, endpoint: selection?.endpoint ?? "" }
      : null);
  const other =
    override ??
    (desktop && desktop !== "codex"
      ? { provider: desktop, endpoint: selection?.endpointFor(desktop) ?? "" }
      : null);
  if (!config && !other) return null;
  if (selection?.disabled || process.env.BIGBUD_DISABLE_WORKSPACE_ACCESS === "1")
    return yield* denied();
  // An accepted draft may have a projected interrupted start before a provider
  // cursor was ever committed. Its durable fence can require requalification,
  // never turn a previous ordinary binding into a private one.
  const retained =
    selection?.confirmed(thread.id) && !binding && !thread.parentThread && !thread.forkOrigin;
  if (selection?.confirmed(thread.id) && binding && !previous && !recover) return yield* denied();
  if (thread.session?.providerName && thread.session.providerName !== provider)
    return yield* denied();
  // The turn-start projector creates a starting session before any provider is
  // launched. Only the exact first pending user message can qualify at epoch zero.
  const first =
    thread.session?.status === "starting" &&
    thread.session.sessionEpoch === 0 &&
    !thread.latestTurn &&
    !thread.parentThread &&
    !thread.forkOrigin &&
    thread.messages.length === 1 &&
    thread.messages[0]?.role === "user" &&
    thread.messages[0].id === thread.pendingTurnStart?.messageId;
  if (other) {
    if (
      config ||
      !coordinator?.directory ||
      other.provider === "conflict" ||
      other.provider !== provider ||
      mode !== "approval-required" ||
      thread.parentThread ||
      thread.forkOrigin ||
      (thread.providerRuntimeExecutionTargetId ?? thread.executionTargetId ?? "local") !==
        "local" ||
      (thread.workspaceExecutionTargetId ?? thread.executionTargetId ?? "local") !== "local"
    )
      return yield* denied();
    if (!matchesIsolationEndpoint(other.provider, other.endpoint)) return yield* denied();
    if (
      binding
        ? binding.threadId !== thread.id ||
          binding.provider !== provider ||
          privateProvider(binding.resumeCursor) !== provider ||
          binding.runtimeMode !== "approval-required" ||
          (binding.providerRuntimeExecutionTargetId ?? binding.executionTargetId ?? "local") !==
            "local" ||
          (binding.workspaceExecutionTargetId ?? binding.executionTargetId ?? "local") !== "local"
        : !first &&
          !active &&
          !retained &&
          (thread.session || thread.latestTurn || thread.messages.length > 1)
    )
      return yield* denied();
    if (!override) {
      if (!selection || !selection.restore(thread.id, other.provider)) return yield* denied();
    } else if (selected && !selection?.activate(thread.id, other.provider)) return yield* denied();
    return privateRuntime(
      other.provider,
      thread.id,
      other.endpoint,
      override ? undefined : selection,
    );
  }
  if (
    !config ||
    provider !== "codex" ||
    mode !== "approval-required" ||
    !matchesIsolationEndpoint("codex", config.endpoint) ||
    (thread.providerRuntimeExecutionTargetId ?? thread.executionTargetId ?? "local") !== "local" ||
    (thread.session != null && !first && !recover && !active && !live && !retained)
  )
    return yield* denied();
  const target = thread.workspaceExecutionTargetId ?? thread.executionTargetId ?? "local";
  if (target !== "local") {
    // Managed remote homes require a dedicated owner. Never treat a server path as local.
    const resolver = coordinator?.resolver;
    if (
      !configured ||
      !resolver ||
      thread.providerRuntimeExecutionTargetId !== "local" ||
      !isRemoteAgentExecutionTarget(target)
    )
      return yield* denied();
    const request = {
      projectId: thread.projectId,
      ...(thread.worktreePath ? { worktreePath: thread.worktreePath } : {}),
    };
    const resolved = yield* resolver.resolve(request);
    if (
      resolved.status !== "resolved" ||
      resolved.destination.owner.executionTargetId !== target ||
      resolved.destination.owner.platform !== "linux" ||
      !resolved.destination.leafIdentity
    )
      return yield* denied();
    const checked = yield* resolver.revalidate(request, resolved.destination);
    if (checked.status !== "resolved" || !resolver.currentRemote(target)) return yield* denied();
    return {
      ...config,
      remoteHome: { executionTargetId: target, cwd: checked.destination.canonicalRoot },
    };
  }
  if (selected && !selection?.activate(thread.id, "codex")) return yield* denied();
  if (!selected && recover && selection?.endpoint && !selection.restore(thread.id, "codex"))
    return yield* denied();
  return thread.projectId === BUILT_IN_CHATS_PROJECT_ID
    ? { ...config, rootless: true as const }
    : config;
});
