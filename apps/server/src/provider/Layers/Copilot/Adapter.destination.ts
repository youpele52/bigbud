import * as Context from "effect/Context";
import type { WorkspaceTurnValue } from "../../../workspace-access/WorkspaceTurn.ts";
import type { ProviderSession } from "@bigbud/contracts/orchestration/provider.ts";

export interface IsolatedCopilotRuntime {
  readonly threadId: string;
  readonly endpoint: string;
  readonly bind: (
    admission: WorkspaceTurnValue["admission"],
    native: { readonly nativeThreadId: string; readonly nativeTurnId: string },
  ) => boolean;
}

export const CopilotDestinationRuntime = Context.Reference<IsolatedCopilotRuntime | null>(
  "@bigbud/server/CopilotDestinationRuntime",
  { defaultValue: () => null },
);

const sessions = new Map<
  string,
  { record: ProviderSession; endpoint: string; idle: () => boolean }
>();
export function pinCopilotWorkerParent(threadId: string, epoch: number, endpoint: string) {
  const entry = sessions.get(threadId);
  return () =>
    !!entry &&
    sessions.get(threadId) === entry &&
    entry.endpoint === endpoint &&
    entry.idle() &&
    isCopilotDestinationSessionQualified(threadId, epoch);
}

export function isCopilotDestinationSessionQualified(threadId: string, epoch: number) {
  const entry = sessions.get(threadId);
  return !!entry && entry.record.sessionEpoch === epoch && entry.record.status !== "closed";
}

export function isIsolatedCopilotCursor(cursor: unknown) {
  return (
    !!cursor &&
    typeof cursor === "object" &&
    "isolatedCopilot" in cursor &&
    cursor.isolatedCopilot === true
  );
}

export function registerIsolatedCopilot(
  record: ProviderSession,
  endpoint: string,
  idle: () => boolean,
) {
  if (sessions.has(record.threadId)) throw new Error("An isolated Copilot session already exists.");
  const entry = { record, endpoint, idle };
  sessions.set(record.threadId, entry);
  return () => {
    if (sessions.get(record.threadId) === entry) sessions.delete(record.threadId);
  };
}
