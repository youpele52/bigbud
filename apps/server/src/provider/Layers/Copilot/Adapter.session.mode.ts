/**
 * Applies the turn's Copilot session mode just before the prompt is sent.
 *
 * The mode comes from the thread's native selection, else from bigbud's legacy plan
 * value. It is set only when it differs from the last mode this session applied.
 *
 * @module Copilot/Adapter.session.mode
 */
import type { ProviderSendTurnInput } from "@bigbud/contracts";
import { Effect } from "effect";

import { ProviderAdapterRequestError } from "../../Errors.ts";
import { selectedNativeOption } from "../../providerModeGroups.native.ts";
import type { ActiveCopilotSession } from "./Adapter.types.ts";
import { copilotModeForTurn } from "./Provider.modes.ts";

export const applyCopilotTurnMode = Effect.fn("Copilot.applyTurnMode")(function* (
  record: ActiveCopilotSession,
  input: Pick<ProviderSendTurnInput, "providerModeSelection" | "interactionMode">,
) {
  const mode = copilotModeForTurn({
    selectedOption: selectedNativeOption(input.providerModeSelection),
    interactionMode: input.interactionMode,
  });
  if (record.appliedMode === mode) return;
  // Sessions start interactive (Phase 0: `mode.get` → "interactive"), so the common case
  // needs no RPC and older runtimes without `mode.set` keep working.
  if (record.appliedMode === undefined && mode === "interactive") return;
  yield* Effect.tryPromise({
    try: async () => {
      const result = await record.session.rpc.mode.set({ mode });
      if (
        result.modeApplied === false ||
        (result.modeApplied === undefined && (await record.session.rpc.mode.get()) !== mode)
      )
        throw new Error("Copilot did not confirm the requested mode.");
    },
    catch: (cause) =>
      new ProviderAdapterRequestError({
        provider: "copilot",
        method: "session.mode.set",
        detail: `Failed to switch GitHub Copilot to ${mode} mode.`,
        cause,
      }),
  });
  record.appliedMode = mode;
});
