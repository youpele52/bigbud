import type { ProviderSession } from "@bigbud/contracts";

/** Full access is explicit user trust; Auto edits broadens only already bounded canonical file mutation. */
export function v2CanonicalActionIsAutomatic(mode: ProviderSession["runtimeMode"], action: string) {
  return (
    mode === "full-access" ||
    (mode === "auto-accept-edits" && (action === "write" || action === "edit"))
  );
}

/** OpenCode `experimental.tool.auto` policy is never guessed. A failed read (timeout, transport or
 * disk error) resolves to `undefined`, meaning "unknown": callers must then require a once-only
 * prompt, never auto-approve and never fail the action outright. Cancellation and errors `blocks`
 * classifies as genuine policy violations still propagate. */
export async function readV2ApprovalPolicy<T>(
  signal: AbortSignal,
  read: () => Promise<T>,
  blocks: (error: unknown) => boolean = () => false,
): Promise<T | undefined> {
  try {
    return await read();
  } catch (error) {
    if (signal.aborted || blocks(error)) throw error;
    return undefined;
  }
}
