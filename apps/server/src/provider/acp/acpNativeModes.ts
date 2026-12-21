/**
 * Which native ACP session mode a Cursor or Devin session runs in.
 *
 * Without a native selection the mode follows bigbud's legacy values through alias
 * matching (plan → a plan mode, Supervised → `ask`, otherwise an implement mode), exactly
 * as the adapters always did. A native selection names the mode itself; it is honoured
 * only while the live session still offers that mode.
 *
 * Redundant switches cost nothing: `runtime.setMode` skips the wire call when the
 * session's current mode (tracked per ACP session) already matches.
 *
 * @module acpNativeModes
 */
import type { ProviderInteractionMode, RuntimeMode } from "@bigbud/contracts";
import type { ProviderModeSelection } from "@bigbud/contracts/orchestration/orchestration.providerModes.ts";
import { Effect } from "effect";
import { AcpRequestError, type AcpError } from "effect-acp/errors";

import { selectedNativeOption } from "../providerModeGroups.native.ts";
import type { AcpSessionModeState } from "./AcpRuntimeModel.ts";
import type { AcpSessionRuntimeShape } from "./AcpSessionRuntime.ts";
import {
  ACP_APPROVAL_MODE_ALIASES,
  ACP_IMPLEMENT_MODE_ALIASES,
  ACP_PLAN_MODE_ALIASES,
  findModeByAliases,
  isPlanMode,
} from "./acpSessionModes.ts";

/** Today's alias mapping from the legacy values to a native mode id. */
export function resolveLegacyAcpModeId(input: {
  readonly interactionMode: ProviderInteractionMode | undefined;
  readonly runtimeMode: RuntimeMode;
  readonly modeState: AcpSessionModeState | undefined;
}): string | undefined {
  const modeState = input.modeState;
  if (!modeState) {
    return undefined;
  }

  if (input.interactionMode === "plan") {
    return findModeByAliases(modeState.availableModes, ACP_PLAN_MODE_ALIASES)?.id;
  }

  const [first, second] =
    input.runtimeMode === "approval-required"
      ? [ACP_APPROVAL_MODE_ALIASES, ACP_IMPLEMENT_MODE_ALIASES]
      : [ACP_IMPLEMENT_MODE_ALIASES, ACP_APPROVAL_MODE_ALIASES];
  return (
    findModeByAliases(modeState.availableModes, first)?.id ??
    findModeByAliases(modeState.availableModes, second)?.id ??
    modeState.availableModes.find((mode) => !isPlanMode(mode))?.id ??
    modeState.currentModeId
  );
}

/** The native mode a session or turn runs in: the selected mode when offered, else legacy. */
export function resolveAcpModeId(input: {
  readonly interactionMode: ProviderInteractionMode | undefined;
  readonly runtimeMode: RuntimeMode;
  readonly modeState: AcpSessionModeState | undefined;
  readonly providerModeSelection?: ProviderModeSelection | undefined;
}): string | undefined {
  const selected = selectedNativeOption(input.providerModeSelection);
  if (
    selected !== undefined &&
    input.modeState?.availableModes.some((mode) => mode.id === selected)
  ) {
    return selected;
  }
  return resolveLegacyAcpModeId(input);
}

/** Switches the session to the resolved native mode (no wire call when already current). */
export function applyAcpSessionMode<E>(input: {
  readonly runtime: AcpSessionRuntimeShape;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode | undefined;
  readonly providerModeSelection?: ProviderModeSelection | undefined;
  readonly mapError: (cause: AcpError) => E;
}): Effect.Effect<void, E> {
  return Effect.gen(function* () {
    const modeId = resolveAcpModeId({
      interactionMode: input.interactionMode,
      runtimeMode: input.runtimeMode,
      modeState: yield* input.runtime.getModeState,
      providerModeSelection: input.providerModeSelection,
    });
    const requested = selectedNativeOption(input.providerModeSelection);
    if (requested && requested !== modeId) {
      return yield* Effect.fail(
        input.mapError(
          new AcpRequestError({
            code: -32602,
            errorMessage:
              "The selected mode is no longer available. Choose another mode before sending.",
          }),
        ),
      );
    }
    if (!modeId) {
      return;
    }
    yield* input.runtime.setMode(modeId).pipe(Effect.mapError(input.mapError));
  });
}
