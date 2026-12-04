import { isAbsolute } from "node:path";
import { sanitizeTerminalAgentTitle } from "../activity/terminalAgentTitle.ts";

const DEFAULT_DEADLINE_MS = 150;
const SESSION_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;

type ReadSession = (
  id: string,
  options: { readonly dir: string },
) => Promise<{ readonly customTitle?: string } | undefined>;

const readClaudeSession: ReadSession = async (id, options) => {
  const { getSessionInfo } = await import("@anthropic-ai/claude-agent-sdk");
  return getSessionInfo(id, options);
};

/** Call only for an owner-verified local session in the server's Claude configuration scope. */
export function createTerminalHookClaudeTitleLookup(
  readSession: ReadSession = readClaudeSession,
  deadlineMs = DEFAULT_DEADLINE_MS,
) {
  // A timeout does not cancel the SDK read. Keep the slot occupied until it actually settles.
  let pending = false;
  return async (input: {
    readonly sessionId: string;
    readonly cwd: string;
    readonly isCurrent: () => boolean;
  }): Promise<string | undefined> => {
    if (
      pending ||
      !SESSION_ID.test(input.sessionId) ||
      !isAbsolute(input.cwd) ||
      !input.isCurrent()
    )
      return undefined;
    pending = true;
    const read = Promise.resolve()
      .then(() => readSession(input.sessionId, { dir: input.cwd }))
      .then(
        (session) => sanitizeTerminalAgentTitle(session?.customTitle),
        () => undefined,
      )
      .finally(() => {
        pending = false;
      });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const title = await Promise.race([
        read,
        new Promise<undefined>((resolve) => {
          timer = setTimeout(resolve, deadlineMs, undefined);
        }),
      ]);
      return input.isCurrent() ? title : undefined;
    } finally {
      clearTimeout(timer);
    }
  };
}
