import type { ProviderSession, ThreadId } from "@bigbud/contracts";
import type { ProviderModeSelection } from "@bigbud/contracts/orchestration/orchestration.providerModes.ts";
import { Effect } from "effect";
import { ProviderAdapterRequestError } from "../Errors.ts";
import type { CursorAdapterShape } from "../Services/Cursor/Adapter.ts";
import type { AcpSessionRuntimeShape } from "./AcpSessionRuntime.ts";
import { resolveAcpModeId } from "./acpNativeModes.ts";

interface LiveSession {
  session: ProviderSession;
  readonly sessionEpoch: number;
  readonly acp: AcpSessionRuntimeShape;
  readonly activeTurnId: unknown;
  readonly pendingApprovals: { readonly size: number };
  autoApprove?: boolean;
}
export function acpAutoApproval(input: {
  readonly runtimeMode: ProviderSession["runtimeMode"];
  readonly providerModeSelection?: ProviderModeSelection | undefined;
}) {
  const access = input.providerModeSelection?.access?.option;
  return access === undefined ? input.runtimeMode === "full-access" : access === "full-access";
}
export function makeAcpModeSetter(
  lookup: (id: ThreadId) => LiveSession | undefined,
): NonNullable<CursorAdapterShape["setProviderModes"]> {
  return Effect.fn("ACP.setProviderModes")(function* (expected, modes) {
    const context = lookup(expected.threadId);
    if (!context || context.sessionEpoch !== (expected.sessionEpoch ?? 0)) return undefined;
    const error = (cause: unknown) =>
      new ProviderAdapterRequestError({
        provider: expected.provider,
        method: "session/set_config_option",
        detail: "The ACP mode change was not confirmed.",
        cause,
      });
    if (context.activeTurnId || context.pendingApprovals.size) return yield* error("ongoing work");
    const state = yield* context.acp.getModeState;
    const id = resolveAcpModeId({
      ...modes,
      interactionMode: modes.interactionMode,
      modeState: state,
    });
    if (
      !id ||
      (modes.providerModeSelection?.mode && modes.providerModeSelection.mode.option !== id)
    )
      return yield* error("unavailable mode");
    if (!acpAutoApproval(modes)) context.autoApprove = false;
    yield* context.acp.setMode(id).pipe(Effect.mapError(error));
    if (
      lookup(expected.threadId) !== context ||
      (yield* context.acp.getModeState)?.currentModeId !== id
    )
      return yield* error("unconfirmed mode");
    context.autoApprove = acpAutoApproval(modes);
    context.session = {
      ...context.session,
      runtimeMode: modes.runtimeMode,
      updatedAt: new Date().toISOString(),
    };
    return context.session;
  });
}
