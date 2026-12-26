import { type MessageId } from "@bigbud/contracts";

import { ComposerReadAloudStop } from "../../composer/ComposerReadAloudStop";
import { openSideChat } from "../../side-chat/sideChat.actions";
import { SideChatHost } from "../../side-chat/SideChatHost";
import { WorkspaceAccess } from "./WorkspaceAccess";
import { ChatViewComposer } from "./ChatViewComposer";
import { useMainComposerAvailable } from "./ChatViewMainComposer.availability";
import { type ChatViewBaseState } from "./chat-view-base-state.hooks";
import { type ChatViewComposerDerivedState } from "./chat-view-composer-derived.hooks";
import { type ChatViewInteractionsState } from "./chat-view-interactions.hooks";
import { type ChatViewRuntimeState } from "./chat-view-runtime.hooks";
import { type ChatViewThreadDerivedState } from "./chat-view-thread-derived.hooks";

export function ChatViewMainComposer({
  isEmptyChat,
  readOnly = false,
  ...props
}: {
  base: ChatViewBaseState;
  composer: ChatViewComposerDerivedState;
  interactions: ChatViewInteractionsState;
  runtime: ChatViewRuntimeState;
  thread: ChatViewThreadDerivedState;
  /** The empty-chat logo is centred above the composer and must not move when it collapses. */
  isEmptyChat: boolean;
  /** Shows only history, for a reason the availability check does not know about. */
  readOnly?: boolean;
  onOpenOrchestra: () => void;
  onOpenReplySource: (messageId: MessageId) => void;
}) {
  const activeThread = props.base.activeThread;
  const available = useMainComposerAvailable(props.base);
  if (!activeThread) return null;
  if (readOnly || !available) {
    // Replies can still be read aloud here, so Escape must be able to stop them.
    return (
      <div className="px-5" data-chat-focus-scope="true" data-default-chat-focus-scope="true">
        <ComposerReadAloudStop />
      </div>
    );
  }

  return (
    <>
      <div
        className="px-3 pt-1.5 pb-1 sm:px-5 sm:pt-2"
        data-chat-focus-scope="true"
        data-default-chat-focus-scope="true"
      >
        <WorkspaceAccess base={props.base} focus={props.runtime.scheduleComposerFocus}>
          <ChatViewComposer
            {...props}
            collapseMode={isEmptyChat ? "keep-height" : "fit"}
            onOpenSideChat={() => {
              void openSideChat(activeThread);
            }}
          />
        </WorkspaceAccess>
      </div>
      <SideChatHost
        mainThreadId={activeThread.id}
        onFocusMainComposer={props.runtime.scheduleComposerFocus}
      />
    </>
  );
}
