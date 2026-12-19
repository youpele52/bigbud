import { type MessageId } from "@bigbud/contracts";

import { openSideChat } from "../../side-chat/sideChat.actions";
import { SideChatHost } from "../../side-chat/SideChatHost";
import { ChatViewComposer } from "./ChatViewComposer";
import { useMainComposerAvailable } from "./ChatViewMainComposer.availability";
import { type ChatViewBaseState } from "./chat-view-base-state.hooks";
import { type ChatViewComposerDerivedState } from "./chat-view-composer-derived.hooks";
import { type ChatViewInteractionsState } from "./chat-view-interactions.hooks";
import { type ChatViewRuntimeState } from "./chat-view-runtime.hooks";
import { type ChatViewThreadDerivedState } from "./chat-view-thread-derived.hooks";

export function ChatViewMainComposer(props: {
  base: ChatViewBaseState;
  composer: ChatViewComposerDerivedState;
  interactions: ChatViewInteractionsState;
  runtime: ChatViewRuntimeState;
  thread: ChatViewThreadDerivedState;
  onOpenOrchestra: () => void;
  onOpenReplySource: (messageId: MessageId) => void;
}) {
  const activeThread = props.base.activeThread;
  const available = useMainComposerAvailable(props.base);
  if (!activeThread || !available) {
    return null;
  }

  return (
    <>
      <div
        className="px-3 pt-1.5 pb-1 sm:px-5 sm:pt-2"
        data-chat-focus-scope="true"
        data-default-chat-focus-scope="true"
      >
        <ChatViewComposer
          {...props}
          collapsible
          onOpenSideChat={() => {
            void openSideChat(activeThread);
          }}
        />
      </div>
      <SideChatHost
        mainThreadId={activeThread.id}
        onFocusMainComposer={props.runtime.scheduleComposerFocus}
      />
    </>
  );
}
