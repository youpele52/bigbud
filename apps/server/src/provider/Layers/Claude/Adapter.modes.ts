import { Effect } from "effect";
import type { ClaudeAdapterShape } from "../../Services/Claude/Adapter.ts";
import { isIsolatedClaudeCursor } from "./Adapter.destination.ts";
import { resolveBasePermissionMode } from "./Adapter.session.permissions.ts";
import { claudePermissionModeForTurn } from "./Provider.modes.ts";
import type { ClaudeSessionContext } from "./Adapter.types.ts";
import { toRequestError } from "./Adapter.utils.errors.ts";

export function makeClaudeModeSetter(
  lookup: (id: ClaudeSessionContext["session"]["threadId"]) => ClaudeSessionContext | undefined,
): NonNullable<ClaudeAdapterShape["setProviderModes"]> {
  return Effect.fn("Claude.setProviderModes")(function* (expected, modes) {
    const context = lookup(expected.threadId);
    if (
      !context ||
      context.sessionEpoch !== (expected.sessionEpoch ?? 0) ||
      isIsolatedClaudeCursor(context.session.resumeCursor)
    )
      return undefined;
    const error = (cause: unknown) =>
      toRequestError(expected.threadId, "session/setPermissionMode", cause);
    if (
      context.session.activeTurnId ||
      context.session.status !== "ready" ||
      context.pendingApprovals.size ||
      context.pendingUserInputs.size
    )
      return yield* error(new Error("Claude has ongoing work."));
    const base = resolveBasePermissionMode(modes.runtimeMode);
    context.allowPermissionBypass ??= context.basePermissionMode === "bypassPermissions";
    if (base === "bypassPermissions" && !context.allowPermissionBypass) return undefined;
    const requested =
      claudePermissionModeForTurn({
        selected: modes.providerModeSelection?.mode,
        interactionMode: modes.interactionMode ?? "default",
        basePermissionMode: base,
      }) ?? base;
    if (context.effectivePermissionMode !== requested) {
      context.effectivePermissionMode = undefined;
      const response = yield* Effect.tryPromise({
        try: () => context.query.setPermissionMode(requested),
        catch: error,
      });
      if (response?.mode !== requested || lookup(expected.threadId) !== context)
        return yield* error(new Error("Claude did not confirm the requested permission mode."));
      context.effectivePermissionMode = requested;
    }
    context.basePermissionMode = base;
    context.session = {
      ...context.session,
      runtimeMode: modes.runtimeMode,
      updatedAt: new Date().toISOString(),
    };
    return context.session;
  });
}
