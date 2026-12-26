import { createContext, useContext, useMemo, type ComponentProps } from "react";
import type { ExtraProps } from "react-markdown";

import type { ParsedTerminalContextEntry } from "~/lib/terminalContext";
import type { MarkdownExtension } from "../../common/BaseMarkdown";
import ChatMarkdown from "../common/ChatMarkdown";
import { textContainsInlineTerminalContextLabels } from "../common/userMessageTerminalContexts";
import {
  createUserMessageRehypePlugin,
  USER_MESSAGE_REMARK_PLUGINS,
  USER_MESSAGE_TOKEN_ATTRIBUTE,
} from "./MessagesTimeline.userMessage.markdown.plugins";
import {
  maskUserMessageTokens,
  type UserMessageToken,
} from "./MessagesTimeline.userMessage.markdown.tokens";
import {
  UserMessageMention,
  type UserMessageMentionContext,
} from "./MessagesTimeline.userMessage.mentions";
import { UserMessageTerminalContextInlineLabel } from "./MessagesTimeline.userMessage.terminalLabel";

const TokenContext = createContext<{
  tokens: ReadonlyArray<UserMessageToken>;
  mentionContext: UserMessageMentionContext;
} | null>(null);

function UserMessageSpan({
  node: _node,
  [USER_MESSAGE_TOKEN_ATTRIBUTE]: tokenIndex,
  ...props
}: ComponentProps<"span"> & ExtraProps & { [USER_MESSAGE_TOKEN_ATTRIBUTE]?: string }) {
  const context = useContext(TokenContext);
  const token = tokenIndex === undefined ? undefined : context?.tokens[Number(tokenIndex)];
  if (!context || !token) return <span {...props} />;
  return token.kind === "mention" ? (
    <UserMessageMention {...context.mentionContext} segment={token.segment} />
  ) : (
    <UserMessageTerminalContextInlineLabel context={token.context} />
  );
}

// Stable identity: a new component here would remount every chip, link and code block.
const COMPONENTS = { span: UserMessageSpan };

export function UserMessageMarkdown(props: {
  text: string;
  terminalContexts: ReadonlyArray<ParsedTerminalContextEntry>;
  mentionContext: UserMessageMentionContext;
}) {
  const { mentionContext, terminalContexts, text } = props;
  const parsed = useMemo(() => {
    const embedded = textContainsInlineTerminalContextLabels(text, terminalContexts);
    const masked = maskUserMessageTokens(text, embedded ? terminalContexts : []);
    const leading = embedded ? [] : terminalContexts;
    const tokens: UserMessageToken[] = [
      ...masked.tokens,
      ...leading.map((context) => ({ kind: "terminal" as const, raw: "", context })),
    ];
    const leadingIndexes = leading.map((_, index) => masked.tokens.length + index);
    const extension: MarkdownExtension = {
      remarkPlugins: USER_MESSAGE_REMARK_PLUGINS,
      rehypePlugins: [createUserMessageRehypePlugin(tokens, leadingIndexes)],
      components: COMPONENTS,
    };
    return { text: masked.text, tokens, extension };
  }, [terminalContexts, text]);
  const tokenContext = useMemo(
    () => ({ tokens: parsed.tokens, mentionContext }),
    [mentionContext, parsed.tokens],
  );

  return (
    <TokenContext value={tokenContext}>
      <ChatMarkdown
        text={parsed.text}
        cwd={mentionContext.cwd}
        className="user-message-markdown text-foreground"
        extension={parsed.extension}
      />
    </TokenContext>
  );
}
