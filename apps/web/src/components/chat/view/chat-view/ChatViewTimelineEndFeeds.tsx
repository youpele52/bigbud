import type { OrchestrationTask } from "@bigbud/contracts/orchestration/orchestration.thread.ts";

import { ChatAgentActivityFeed } from "../../agents/ChatAgentActivityFeed";
import type { SubagentStopHandler } from "../../agents/SubagentRow.stop";
import { CHAT_COLUMN_CLASS_NAME } from "../../common/chatColumn";
import { type ChatViewBaseState } from "./chat-view-base-state.hooks";
import { type ChatViewInteractionsState } from "./chat-view-interactions.hooks";
import { type ChatViewRuntimeState } from "./chat-view-runtime.hooks";
import { type ChatViewThreadDerivedState } from "./chat-view-thread-derived.hooks";
import { useMainComposerAvailable } from "./ChatViewMainComposer.availability";
import { ChatViewPendingRequestCards } from "./ChatViewPendingRequestCards";

/** Live cards after the last timeline row: running subagents, then requests awaiting the user. */
export function ChatViewTimelineEndFeeds({
  base,
  thread,
  interactions,
  runtime,
  agents,
  onStopSubagent,
  canAnswer,
}: {
  base: ChatViewBaseState;
  thread: ChatViewThreadDerivedState;
  interactions: ChatViewInteractionsState;
  runtime: ChatViewRuntimeState;
  agents: ReadonlyArray<OrchestrationTask>;
  onStopSubagent?: SubagentStopHandler | undefined;
  /** False where the main composer is hidden (retained history), as the question was before. */
  canAnswer: boolean;
}) {
  const composerAvailable = useMainComposerAvailable(base);
  return (
    <>
      <ChatAgentActivityFeed
        agents={agents}
        nowIso={thread.nowIso}
        onStopSubagent={onStopSubagent}
      />
      {canAnswer && composerAvailable ? (
        <ChatViewPendingRequestCards
          thread={thread}
          interactions={interactions}
          runtime={runtime}
          className={`${CHAT_COLUMN_CLASS_NAME} pt-2`}
        />
      ) : null}
    </>
  );
}
