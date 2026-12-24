import { OrchestrationCommandInvariantError } from "../Errors.ts";
import { isInfoCommand, ohMyPiCommand } from "../../provider/Layers/OhMyPi/Adapter.commands.ts";
import { toNonEmptyProviderInput } from "./ProviderCommandReactorHelpers.ts";
import type {
  ChatAttachment,
  OrchestrationThread,
  ProviderKind,
  ProviderSession,
} from "@bigbud/contracts";

import { FRESH_REPLAY_EXCLUDED_PROVIDERS } from "./ProviderCommandReactorSessionOps.recovery.turnStart.ts";

/**
 * Whether the provider context must be rebuilt from the bigbud transcript. Attachments do not
 * prevent the rebuild: they are forwarded to the provider separately (plan D14).
 *
 * Providers whose "fresh" session is not isolated (gate G2a) resume their own native history
 * instead, so an inactive thread of theirs is restarted from its saved binding, never replayed.
 * A bootstrap source or a fork's copied transcript still seeds a thread with no native history yet.
 */
export function shouldRebuildProviderContextFromTranscript(input: {
  readonly provider: ProviderKind;
  readonly thread: OrchestrationThread;
  readonly bootstrapThread: OrchestrationThread | null;
  readonly activeSession: ProviderSession | undefined;
  readonly messageText: string;
  readonly attachments: ReadonlyArray<ChatAttachment>;
  readonly workspaceCwd?: string;
}): boolean {
  if (input.bootstrapThread) {
    return input.bootstrapThread.messages.length > 0;
  }
  if (input.activeSession) {
    return (
      input.workspaceCwd !== undefined &&
      input.activeSession.cwd !== input.workspaceCwd &&
      !FRESH_REPLAY_EXCLUDED_PROVIDERS.has(input.provider) &&
      input.thread.messages.length > 1
    );
  }
  if (FRESH_REPLAY_EXCLUDED_PROVIDERS.has(input.provider) && hasNativeHistory(input.thread)) {
    return false;
  }
  return input.thread.messages.length > 1;
}

/**
 * Only a fork starts on an empty native session: its copied messages carry `turnId: null`, so its
 * own first reply marks native history. (The session is projected "starting" before any send, so
 * it cannot tell.) A fork whose replayed turn was admitted but never replied replays again.
 */
function hasNativeHistory(thread: OrchestrationThread): boolean {
  return (
    thread.forkOrigin === undefined ||
    thread.messages.some((message) => message.role === "assistant" && message.turnId !== null)
  );
}

/** Native builtins must begin at byte zero. Never extract commands from expanded context. */
export function providerTurnText(
  provider: ProviderKind,
  original: string,
  standalone: boolean,
  workspaceNotice: string | null | undefined,
  resources: string | null | undefined,
  expanded: string | undefined,
) {
  if (provider === "ohMyPi" && standalone && isInfoCommand(original.trim())) return original.trim();
  // Do not turn malformed commands (possibly containing credentials) into a model prompt.
  if (provider === "ohMyPi" && /^\/mcp(?:\s|$)/u.test(original.trim())) {
    return standalone ? (ohMyPiCommand(original) ?? null) : null;
  }
  return toNonEmptyProviderInput(
    [
      "Always use full absolute filesystem paths on the file's host for Markdown file-link targets, inline file references, and HTML file-link hrefs (including render_html); never use relative paths.",
      workspaceNotice,
      resources,
      expanded,
    ]
      .filter(Boolean)
      .join("\n\n"),
  );
}

export const invalidMcpCommand = () =>
  new OrchestrationCommandInvariantError({
    commandType: "thread.turn.start",
    detail:
      "Send /mcp list, /mcp enable <name> or /mcp disable <name> by itself, without attachments or a workspace switch.",
  });
