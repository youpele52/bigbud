import type {
  OrchestrationQueuedPrompt,
  OrchestrationThread,
  ProviderKind,
} from "@bigbud/contracts";
import * as Context from "effect/Context";

export type IsProviderHeld = (provider: ProviderKind) => boolean;
export const noProviderHeld: IsProviderHeld = () => false;

/**
 * Providers whose tool is being updated by Maintenance. Deciders read it, so every turn start and
 * queue flush sees one answer; it defaults to "nothing held" outside the engine.
 */
export const ProviderHold = Context.Reference<IsProviderHeld>("bigbud/orchestration/ProviderHold", {
  defaultValue: () => noProviderHeld,
});

/** The provider a prompt's turn would really use, which may differ from the thread's own. */
export function turnProvider(
  thread: Pick<OrchestrationThread, "modelSelection">,
  prompt?: Pick<OrchestrationQueuedPrompt, "modelSelection"> | undefined,
): ProviderKind {
  // A retired provider is never held, because nothing can update or start it.
  return (prompt?.modelSelection ?? thread.modelSelection).provider as ProviderKind;
}
