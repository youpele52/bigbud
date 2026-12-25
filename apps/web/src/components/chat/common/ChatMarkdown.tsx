import { memo } from "react";

import {
  BaseMarkdown,
  type MarkdownAnchorClick,
  type MarkdownExtension,
} from "../../common/BaseMarkdown";
import {
  ChatFileTargetContextMenu,
  useChatFileTargetContextMenu,
} from "./ChatFileTargetContextMenu";

interface ChatMarkdownProps {
  text: string;
  cwd: string | undefined;
  isStreaming?: boolean;
  className?: string;
  onAnchorClick?: ((input: MarkdownAnchorClick) => void) | undefined;
  extension?: MarkdownExtension | undefined;
}

function ChatMarkdown({
  text,
  cwd,
  isStreaming = false,
  className,
  onAnchorClick,
  extension,
}: ChatMarkdownProps) {
  const { contextMenuState, hideContextMenu, showContextMenu } = useChatFileTargetContextMenu();

  return (
    <>
      <BaseMarkdown
        text={text}
        cwd={cwd}
        isStreaming={isStreaming}
        className={className}
        onFileContextMenu={showContextMenu}
        onAnchorClick={onAnchorClick}
        extension={extension}
      />
      <ChatFileTargetContextMenu contextMenuState={contextMenuState} onClose={hideContextMenu} />
    </>
  );
}

export default memo(ChatMarkdown);
