import type { ModelSelection, OrchestrationThread } from "@bigbud/contracts";
import {
  deriveDelegatedModelChoiceRecord,
  modelSelectionKey,
} from "@bigbud/shared/delegatedModelChoice";
import { usesAcpReasoningOption } from "@bigbud/shared/model";

/** The ACP `reasoning` option for Cursor, Devin and Antigravity selections; otherwise undefined. */
function acpReasoningOption(selection: ModelSelection): string | undefined {
  if (!usesAcpReasoningOption(selection.provider)) return undefined;
  const options = selection.options;
  return options && "reasoning" in options ? options.reasoning : undefined;
}

/**
 * The exact delegated ACP effort for this turn: only when the parent's verified initial
 * delegation resolved this exact model and configured this exact `reasoning` level.
 */
export function resolveExactDelegatedAcpEffort(input: {
  readonly thread: OrchestrationThread;
  readonly selection: ModelSelection;
  readonly requestMessageId: string | undefined;
}): string | undefined {
  const { thread, selection } = input;
  const reasoning = acpReasoningOption(selection);
  if (!thread.parentThread || !reasoning) return undefined;
  const verified = thread.messages
    .find(({ id }) => id === input.requestMessageId)
    ?.originSegments?.some((segment) => segment.kind === "initialDelegation" && segment.verified);
  if (!verified) return undefined;
  const record = deriveDelegatedModelChoiceRecord(thread.activities);
  return record?.status === "resolved" &&
    !record.cancelled &&
    record.effort?.configured === reasoning &&
    modelSelectionKey(record.used) === modelSelectionKey(selection)
    ? record.effort.configured
    : undefined;
}
