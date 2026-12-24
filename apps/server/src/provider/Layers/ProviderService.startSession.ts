import type { ProviderModeSelection } from "@bigbud/contracts/orchestration/orchestration.providerModes.ts";
import {
  compatibleIsolation,
  currentPrivateRuntime,
  privateProvider,
} from "../../workspace-access/WorkspacePrivateRuntime.ts";
import { type ProviderSession, type ThreadId } from "@bigbud/contracts";
import { Duration, Effect, Exit, Option } from "effect";

import {
  providerMetricAttributes,
  providerSessionsTotal,
  withMetrics,
} from "../../observability/Metrics.ts";
import type { AnalyticsServiceShape } from "../../telemetry/Services/AnalyticsService.ts";
import type { ProviderServiceError } from "../Errors.ts";
import type { ProviderAdapterRegistryShape } from "../Services/ProviderAdapterRegistry.ts";
import type { ProviderSessionDirectoryShape } from "../Services/ProviderSessionDirectory.ts";
import type { ProviderSessionDirectoryWriteError } from "../Services/ProviderSessionDirectory.ts";
import type { ProviderServiceShape } from "../Services/ProviderService.ts";
import type { ProviderCapabilitiesResolver } from "../providerCapabilities.ts";
import { toValidationError } from "./ProviderServiceHelpers.ts";
import { prepareProviderSession } from "./ProviderService.prepareSession.ts";
import { restoreV2StartSelection } from "./ProviderService.modelSelection.v2.ts";
import { assertProviderWorktreeIdentity } from "./ProviderService.worktreeIdentity.ts";
import { hasCodexRewindMarker } from "../Services/ProviderRewind.ts";
import { hasPendingInspectionTerminal } from "../Services/ProviderInspectionTerminal.ts";
import {
  isSshTargetDisconnected,
  RemoteTargetDisconnectedError,
} from "../../ssh/sshTargetDisconnects.ts";

const PROVIDER_SESSION_START_TIMEOUT = Duration.seconds(45);

type UpsertSessionBinding = (
  session: ProviderSession,
  threadId: ThreadId,
  extra?: {
    readonly providerModeSelection?: ProviderModeSelection | null | undefined;
    readonly modelSelection?: unknown;
  },
) => Effect.Effect<void, ProviderSessionDirectoryWriteError>;

export function makeStartSessionInternal(input: {
  readonly registry: ProviderAdapterRegistryShape;
  readonly directory: ProviderSessionDirectoryShape;
  readonly upsertSessionBinding: UpsertSessionBinding;
  readonly analytics: AnalyticsServiceShape;
  readonly serverSettings: {
    readonly getSettings: Effect.Effect<
      {
        readonly providers: Record<string, { readonly enabled: boolean }>;
      },
      Error
    >;
  };
  readonly getProviderCapabilities: ProviderCapabilitiesResolver;
  readonly isProviderComposed: (provider: ProviderSession["provider"]) => boolean;
  readonly isToolUpdating?: ((provider: ProviderSession["provider"]) => boolean) | undefined;
  readonly stopStaleSessionsForThread: (args: {
    readonly threadId: ThreadId;
    readonly currentProvider: ProviderSession["provider"];
  }) => Effect.Effect<void>;
  readonly options?: {
    readonly reusePersistedResumeCursor?: boolean;
  };
}): ProviderServiceShape["startSession"] {
  return Effect.fn("startSession")(function* (threadId, rawInput): Effect.fn.Return<
    ProviderSession,
    ProviderServiceError
  > {
    const persistedBinding = Option.getOrUndefined(yield* input.directory.getBinding(threadId));
    if (
      hasCodexRewindMarker(persistedBinding?.runtimePayload) ||
      hasPendingInspectionTerminal(persistedBinding?.runtimePayload)
    )
      return yield* toValidationError(
        "ProviderService.startSession",
        "Incomplete Codex rewind blocks session restart; retained native evidence is unchanged.",
      );
    yield* assertProviderWorktreeIdentity(threadId);
    const prepared = yield* prepareProviderSession(input, threadId, rawInput, persistedBinding);
    if (!(yield* compatibleIsolation(threadId, prepared.provider, persistedBinding)))
      return yield* toValidationError(
        "ProviderService.startSession",
        "An isolated thread cannot start an ordinary or different provider session.",
      );
    const startInput =
      prepared.provider === "opencodeV2"
        ? {
            ...prepared,
            modelSelection: yield* restoreV2StartSelection(
              prepared,
              persistedBinding,
              input.options?.reusePersistedResumeCursor !== false,
            ),
          }
        : prepared;

    yield* Effect.annotateCurrentSpan({
      "provider.operation": "start-session",
      "provider.kind": startInput.provider,
      "provider.thread_id": threadId,
      "provider.runtime_mode": startInput.runtimeMode,
    });

    return yield* Effect.gen(function* () {
      const adapter = yield* input.registry.getByProvider(startInput.provider);
      const recoveryMode = adapter.capabilities.sessionRecovery;
      const recoveryUnsupported = recoveryMode === "unsupported";
      if (startInput.resumeCursor !== undefined && recoveryUnsupported) {
        return yield* toValidationError(
          "ProviderService.startSession",
          `Provider '${startInput.provider}' does not support session recovery.`,
        );
      }
      const effectiveResumeCursor =
        recoveryMode === "fresh-restart"
          ? undefined
          : (startInput.resumeCursor ??
            (!recoveryUnsupported &&
            input.options?.reusePersistedResumeCursor !== false &&
            persistedBinding?.provider === startInput.provider
              ? persistedBinding.resumeCursor
              : undefined));
      let admitted = false;
      let adapterAttempted = false;
      const restoreBinding = persistedBinding
        ? input.directory.upsert(persistedBinding)
        : input.directory.remove(threadId);
      const rollbackStart = Effect.gen(function* () {
        const stopExit = adapterAttempted
          ? yield* Effect.exit(adapter.stopSession(threadId))
          : Exit.void;
        const restoreExit = admitted ? yield* Effect.exit(restoreBinding) : Exit.void;
        if (Exit.isFailure(stopExit)) {
          yield* Effect.logWarning("provider session rollback stop failed", {
            provider: startInput.provider,
            threadId,
            cause: stopExit.cause,
          });
        }
        if (Exit.isFailure(restoreExit)) {
          yield* Effect.logWarning("provider session rollback binding restore failed", {
            provider: startInput.provider,
            threadId,
            cause: restoreExit.cause,
          });
        }
      });

      return yield* Effect.gen(function* () {
        const runtime = yield* currentPrivateRuntime;
        // If the server exits between admission and adapter readiness, a fresh
        // restart must still recognize this as an isolated session.
        const fence =
          runtime?.provider === "claudeAgent"
            ? { threadId, isolatedClaude: true }
            : runtime?.provider === "copilot"
              ? { threadId, isolatedCopilot: true }
              : runtime?.provider === "pi"
                ? { threadId, isolatedPi: true }
                : undefined;
        yield* input.directory.upsert({
          ...(fence ? { resumeCursor: fence } : {}),
          threadId,
          provider: startInput.provider,
          providerRuntimeExecutionTargetId: startInput.providerRuntimeExecutionTargetId,
          workspaceExecutionTargetId: startInput.workspaceExecutionTargetId,
          executionTargetId: startInput.executionTargetId,
          runtimeMode: startInput.runtimeMode,
          status: "starting",
          runtimePayload: {
            ...(startInput.sessionEpoch !== undefined
              ? { sessionEpoch: startInput.sessionEpoch }
              : {}),
            ...(startInput.cwd ? { cwd: startInput.cwd } : {}),
            ...(startInput.modelSelection ? { modelSelection: startInput.modelSelection } : {}),
            lastRuntimeEvent: "provider.startSession.admitted",
            explicitlyStopped: false,
            lastRuntimeEventAt: new Date().toISOString(),
          },
        });
        admitted = true;
        adapterAttempted = true;
        const sessionOption = yield* adapter
          .startSession({
            ...startInput,
            ...(effectiveResumeCursor !== undefined ? { resumeCursor: effectiveResumeCursor } : {}),
          })
          .pipe(Effect.timeoutOption(PROVIDER_SESSION_START_TIMEOUT));
        const adapterSession =
          Option.getOrUndefined(sessionOption) ??
          (yield* toValidationError(
            "ProviderService.startSession",
            `Provider '${startInput.provider}' session startup timed out after ${Duration.toSeconds(PROVIDER_SESSION_START_TIMEOUT)}s before the first turn could be sent.`,
          ));
        if (
          runtime &&
          (privateProvider(adapterSession.resumeCursor) !== runtime.provider ||
            adapterSession.threadId !== threadId ||
            adapterSession.sessionEpoch === undefined ||
            !runtime.qualified(threadId, adapterSession.sessionEpoch))
        )
          return yield* toValidationError(
            "ProviderService.startSession",
            "The private provider did not attest its session.",
          );
        if (adapterSession.provider !== adapter.provider) {
          return yield* toValidationError(
            "ProviderService.startSession",
            `Adapter/provider mismatch: requested '${adapter.provider}', received '${adapterSession.provider}'.`,
          );
        }
        // Adapters register a session only after spawning, so a Disconnect may have listed
        // sessions before this one existed. Failing here rolls the adapter session back.
        const disconnectedTarget = [
          startInput.providerRuntimeExecutionTargetId,
          startInput.workspaceExecutionTargetId,
          startInput.executionTargetId,
        ].find((target) => isSshTargetDisconnected(target));
        if (disconnectedTarget !== undefined) {
          const disconnected = new RemoteTargetDisconnectedError(disconnectedTarget);
          return yield* toValidationError(
            "ProviderService.startSession",
            disconnected.message,
            disconnected,
          );
        }
        const session: ProviderSession = {
          ...adapterSession,
          ...(startInput.sessionEpoch !== undefined
            ? { sessionEpoch: startInput.sessionEpoch }
            : {}),
        };

        yield* input.stopStaleSessionsForThread({
          threadId,
          currentProvider: adapter.provider,
        });
        yield* input.upsertSessionBinding(session, threadId, {
          providerModeSelection: startInput.providerModeSelection ?? null,
          modelSelection: startInput.modelSelection,
        });
        yield* input.analytics.record("provider.session.started", {
          provider: session.provider,
          runtimeMode: startInput.runtimeMode,
          hasResumeCursor: session.resumeCursor !== undefined,
          hasCwd: typeof startInput.cwd === "string" && startInput.cwd.trim().length > 0,
          hasModel:
            typeof startInput.modelSelection?.model === "string" &&
            startInput.modelSelection.model.trim().length > 0,
        });

        return session;
      }).pipe(Effect.onError(() => rollbackStart.pipe(Effect.orDie)));
    }).pipe(
      withMetrics({
        counter: providerSessionsTotal,
        attributes: providerMetricAttributes(startInput.provider, { operation: "start" }),
      }),
      Effect.mapError((error) => error as ProviderServiceError),
    );
  });
}
