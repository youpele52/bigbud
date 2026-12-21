import { mergeLegacyProviderModes } from "@bigbud/shared/providerModes.legacy";
import {
  RUNTIME_MODE_RANK,
  deriveProviderModes,
  selectionFromLegacy,
  validateProviderModeSelection,
} from "@bigbud/shared/providerModes";
/**
 * Normalises client provider-mode commands: validates the selection against the
 * thread's provider groups and fills in the derived legacy values.
 *
 * @module Normalizer.providerModes
 */
import {
  OrchestrationDispatchCommandError,
  type ClientOrchestrationCommand,
  type OrchestrationCommand,
} from "@bigbud/contracts";
import type {
  ProviderInteractionMode,
  RuntimeMode,
} from "@bigbud/contracts/orchestration/orchestration.provider.ts";
import type { ProviderModeSelection } from "@bigbud/contracts/orchestration/orchestration.providerModes.ts";
import { Effect, Option } from "effect";

import { ProviderRegistry } from "../provider/Services/ProviderRegistry.ts";
import { resolveProviderModeSelection } from "./providerModeCommand.ts";
import {
  getOrchestrationThread,
  OrchestrationEngineService,
} from "./Services/OrchestrationEngine.ts";

type ProviderModesSetClientCommand = Extract<
  ClientOrchestrationCommand,
  { type: "thread.provider-modes.set" }
>;

interface CreateModeFields {
  readonly modelSelection: { readonly provider: string };
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly providerModeSelection?: ProviderModeSelection | undefined;
}

const validatedCreateModes = Effect.fn("validatedCreateModes")(function* <
  T extends CreateModeFields,
>(create: T) {
  if (create.providerModeSelection === undefined) return create;
  const registry = yield* Effect.serviceOption(ProviderRegistry);
  if (Option.isNone(registry)) {
    return yield* new OrchestrationDispatchCommandError({
      message: "Provider modes cannot be validated on this server.",
    });
  }
  const resolved = resolveProviderModeSelection({
    provider: create.modelSelection.provider,
    providers: yield* registry.value.getProviders,
    selection: create.providerModeSelection,
  });
  if (!resolved.ok) {
    return yield* new OrchestrationDispatchCommandError({ message: resolved.message });
  }
  return {
    ...create,
    providerModeSelection: resolved.selection,
    runtimeMode: resolved.runtimeMode,
    interactionMode: resolved.interactionMode,
  };
});

/**
 * Validates the selection a new thread is created with (`thread.create`, or a first turn's
 * bootstrap) and replaces the client's legacy values with the derived ones.
 */
export const withValidatedCreateModeSelection = Effect.fn("withValidatedCreateModeSelection")(
  function* <C extends ClientOrchestrationCommand>(command: C) {
    if (command.type === "thread.create") {
      return (yield* validatedCreateModes(command)) as C;
    }
    if (
      (command.type === "thread.turn.start" || command.type === "thread.message.submit") &&
      command.bootstrap?.createThread?.providerModeSelection !== undefined
    ) {
      const createThread = yield* validatedCreateModes(command.bootstrap.createThread);
      return {
        ...command,
        providerModeSelection: createThread.providerModeSelection,
        runtimeMode: createThread.runtimeMode,
        interactionMode: createThread.interactionMode,
        bootstrap: { ...command.bootstrap, createThread },
      } as C;
    }
    if (
      command.type === "thread.turn.start" ||
      command.type === "thread.message.submit" ||
      command.type === "thread.queued-prompt.flush"
    ) {
      const fields =
        command.type === "thread.queued-prompt.flush"
          ? command.releaseSettings
          : (command as Extract<
              ClientOrchestrationCommand,
              { type: "thread.turn.start" | "thread.message.submit" }
            >);
      if (!fields?.providerModeSelection) return command;
      const engine = yield* Effect.serviceOption(OrchestrationEngineService);
      const registry = yield* Effect.serviceOption(ProviderRegistry);
      const thread = Option.isSome(engine)
        ? yield* getOrchestrationThread(engine.value, command.threadId)
        : undefined;
      const bootstrap =
        command.type !== "thread.queued-prompt.flush" ? command.bootstrap?.createThread : undefined;
      const provider =
        bootstrap?.modelSelection.provider ??
        thread?.session?.providerName ??
        thread?.modelSelection.provider;
      if (
        !provider ||
        Option.isNone(registry) ||
        (fields.modelSelection && fields.modelSelection.provider !== provider)
      )
        return yield* new OrchestrationDispatchCommandError({
          message: "The selected provider does not match this thread.",
        });
      const providers = yield* registry.value.getProviders;
      const resolved = resolveProviderModeSelection({
        providers,
        provider,
        selection: fields.providerModeSelection,
      });
      if (!resolved.ok)
        return yield* new OrchestrationDispatchCommandError({ message: resolved.message });
      if (
        thread?.session &&
        thread.session.status !== "stopped" &&
        RUNTIME_MODE_RANK[resolved.runtimeMode] > RUNTIME_MODE_RANK[thread.runtimeMode] &&
        providers
          .find((status) => status.provider === provider)
          ?.modeGroups?.some((group) => group.apply === "in-session")
      )
        return yield* new OrchestrationDispatchCommandError({
          message: "Confirm the access change before sending this turn.",
        });
      const modes = {
        providerModeSelection: resolved.selection,
        runtimeMode: resolved.runtimeMode,
        interactionMode: resolved.interactionMode,
      };
      return (
        command.type === "thread.queued-prompt.flush"
          ? { ...command, releaseSettings: { ...fields, ...modes } }
          : { ...command, ...modes }
      ) as C;
    }
    return command;
  },
);

export const normalizeProviderModesSetCommand = Effect.fn("normalizeProviderModesSetCommand")(
  function* (command: ProviderModesSetClientCommand) {
    const engine = yield* Effect.serviceOption(OrchestrationEngineService);
    const registry = yield* Effect.serviceOption(ProviderRegistry);
    if (Option.isNone(engine) || Option.isNone(registry)) {
      return yield* new OrchestrationDispatchCommandError({
        message: "Provider modes cannot be validated on this server.",
      });
    }
    const thread = yield* getOrchestrationThread(engine.value, command.threadId);
    if (!thread) {
      return yield* new OrchestrationDispatchCommandError({
        message: `Thread ${command.threadId} does not exist.`,
      });
    }
    const provider = thread.session?.providerName ?? thread.modelSelection.provider;
    const providers = yield* registry.value.getProviders;
    const groups = providers.find((status) => status.provider === provider)?.modeGroups;
    const resolved = resolveProviderModeSelection({
      provider,
      providers,
      selection: command.selection,
    });
    if (!resolved.ok) {
      return yield* new OrchestrationDispatchCommandError({ message: resolved.message });
    }
    if (thread.session && thread.session.status !== "stopped" && thread.session.activeTurnId) {
      return yield* new OrchestrationDispatchCommandError({
        message: "Finish the active turn before changing modes.",
      });
    }
    if (thread.pendingSelection)
      return yield* new OrchestrationDispatchCommandError({
        message: "Wait for the provider to confirm the previous mode change.",
      });
    // Retain the last confirmed choice for every in-session change. Lowering still
    // closes bigbud gates immediately, even when the adapter is unreachable.
    const needsConfirmation =
      thread.session &&
      thread.session.status !== "stopped" &&
      groups?.some((group) => group.apply === "in-session");
    const previous =
      needsConfirmation && groups
        ? (thread.providerModeSelection ??
          selectionFromLegacy(groups, thread.runtimeMode, thread.interactionMode))
        : null;
    if (
      needsConfirmation &&
      (!previous ||
        !groups ||
        validateProviderModeSelection(groups, previous).length > 0 ||
        deriveProviderModes(groups, previous).runtimeMode !== thread.runtimeMode)
    )
      return yield* new OrchestrationDispatchCommandError({
        message: "The current mode is unavailable. Refresh before changing access.",
      });
    return {
      type: "thread.provider-modes.set",
      commandId: command.commandId,
      threadId: command.threadId,
      selection: previous ?? resolved.selection,
      runtimeMode:
        previous && RUNTIME_MODE_RANK[resolved.runtimeMode] > RUNTIME_MODE_RANK[thread.runtimeMode]
          ? thread.runtimeMode
          : resolved.runtimeMode,
      interactionMode: previous ? thread.interactionMode : resolved.interactionMode,
      ...(previous ? { pendingSelection: resolved.selection } : {}),
      createdAt: command.createdAt,
    } satisfies OrchestrationCommand;
  },
);

export const normalizeLegacyModeCommand = Effect.fn("normalizeLegacyModeCommand")(function* (
  command: Extract<
    ClientOrchestrationCommand,
    { type: "thread.runtime-mode.set" | "thread.interaction-mode.set" }
  >,
) {
  const engine = yield* Effect.serviceOption(OrchestrationEngineService);
  const registry = yield* Effect.serviceOption(ProviderRegistry);
  if (Option.isNone(engine) || Option.isNone(registry)) return command;
  const thread = yield* getOrchestrationThread(engine.value, command.threadId);
  if (!thread) return command;
  const provider = thread.session?.providerName ?? thread.modelSelection.provider;
  const groups = (yield* registry.value.getProviders).find(
    (item) => item.provider === provider,
  )?.modeGroups;
  if (!groups?.length) return command;
  const selection = mergeLegacyProviderModes(groups, thread, {
    runtimeMode:
      command.type === "thread.runtime-mode.set" ? command.runtimeMode : thread.runtimeMode,
    interactionMode:
      command.type === "thread.interaction-mode.set"
        ? command.interactionMode
        : thread.interactionMode,
  });
  if (!selection) return command;
  return yield* normalizeProviderModesSetCommand({
    ...command,
    type: "thread.provider-modes.set",
    selection,
  });
});

export function normalizeModeCommand(command: ClientOrchestrationCommand) {
  return command.type === "thread.runtime-mode.set" ||
    command.type === "thread.interaction-mode.set"
    ? normalizeLegacyModeCommand(command)
    : Effect.succeed(undefined);
}
