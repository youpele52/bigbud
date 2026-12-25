import { memo, useMemo, type ReactNode } from "react";
import {
  buildInlineTerminalContextText,
  formatInlineTerminalContextLabel,
  textContainsInlineTerminalContextLabels,
} from "../common/userMessageTerminalContexts";
import { type ParsedTerminalContextEntry } from "~/lib/terminalContext";
import { useServerDiscoveredAgents, useServerDiscoveredSkills } from "../../../rpc/serverState";
import { USER_MESSAGE_MARKDOWN_MAX_CHARS } from "../../../constants/userMessageMarkdown";
import { RenderFallbackBoundary } from "../../common/RenderFallbackBoundary";
import { UserMessageMarkdown } from "./MessagesTimeline.userMessage.markdown";
import {
  UserMessageMentionText,
  type UserMessageMentionContext,
} from "./MessagesTimeline.userMessage.mentions";
import { buildReferencedSourcePathLookup } from "./MessagesTimeline.userMessage.sources";
import { UserMessageTerminalContextInlineLabel } from "./MessagesTimeline.userMessage.terminalLabel";

interface UserMessageBodyProps {
  text: string;
  sourceText?: string;
  terminalContexts: ParsedTerminalContextEntry[];
  cwd: string | undefined;
  preferredProvider?: string | undefined;
}

/**
 * Timeline rows derive a new `terminalContexts` array on every render, about once a second during
 * work. Compare its contents so that unchanged messages are not parsed again.
 */
function areUserMessageBodyPropsEqual(
  previous: UserMessageBodyProps,
  next: UserMessageBodyProps,
): boolean {
  return (
    previous.text === next.text &&
    previous.sourceText === next.sourceText &&
    previous.cwd === next.cwd &&
    previous.preferredProvider === next.preferredProvider &&
    previous.terminalContexts.length === next.terminalContexts.length &&
    previous.terminalContexts.every((context, index) => {
      const other = next.terminalContexts[index];
      return context.header === other?.header && context.body === other.body;
    })
  );
}

export const UserMessageBody = memo(function UserMessageBody(props: UserMessageBodyProps) {
  const discoveredAgents = useServerDiscoveredAgents();
  const discoveredSkills = useServerDiscoveredSkills();
  const references = useMemo(
    () => buildReferencedSourcePathLookup(props.sourceText ?? props.text),
    [props.sourceText, props.text],
  );
  const mentionContext = useMemo(
    () => ({
      cwd: props.cwd,
      references,
      discoveredAgents,
      discoveredSkills,
      preferredProvider: props.preferredProvider,
    }),
    [props.cwd, references, discoveredAgents, discoveredSkills, props.preferredProvider],
  );
  const plainBody = (
    <UserMessagePlainBody
      text={props.text}
      terminalContexts={props.terminalContexts}
      mentionContext={mentionContext}
    />
  );

  if (props.text.length === 0 || props.text.length > USER_MESSAGE_MARKDOWN_MAX_CHARS) {
    return plainBody;
  }
  return (
    <RenderFallbackBoundary fallback={plainBody}>
      <div data-chat-cite-content>
        <UserMessageMarkdown
          text={props.text}
          terminalContexts={props.terminalContexts}
          mentionContext={mentionContext}
        />
      </div>
    </RenderFallbackBoundary>
  );
}, areUserMessageBodyPropsEqual);

function UserMessagePlainBody(props: {
  text: string;
  terminalContexts: ParsedTerminalContextEntry[];
  mentionContext: UserMessageMentionContext;
}) {
  if (props.terminalContexts.length > 0) {
    const hasEmbeddedInlineLabels = textContainsInlineTerminalContextLabels(
      props.text,
      props.terminalContexts,
    );
    const inlinePrefix = buildInlineTerminalContextText(props.terminalContexts);
    const inlineNodes: ReactNode[] = [];
    if (hasEmbeddedInlineLabels) {
      let cursor = 0;
      for (const context of props.terminalContexts) {
        const label = formatInlineTerminalContextLabel(context.header);
        const matchIndex = props.text.indexOf(label, cursor);
        if (matchIndex === -1) {
          inlineNodes.length = 0;
          break;
        }
        if (matchIndex > cursor) {
          inlineNodes.push(
            <UserMessageMentionText
              key={`before:${cursor}`}
              text={props.text.slice(cursor, matchIndex)}
              {...props.mentionContext}
            />,
          );
        }
        inlineNodes.push(
          <UserMessageTerminalContextInlineLabel
            key={`context:${context.header}`}
            context={context}
          />,
        );
        cursor = matchIndex + label.length;
      }
      if (inlineNodes.length > 0) {
        if (cursor < props.text.length) {
          inlineNodes.push(
            <UserMessageMentionText
              key={`rest:${cursor}`}
              text={props.text.slice(cursor)}
              {...props.mentionContext}
            />,
          );
        }
        return (
          <div
            data-chat-cite-content
            className="whitespace-pre-wrap wrap-break-word text-sm leading-relaxed text-foreground"
          >
            {inlineNodes}
          </div>
        );
      }
    }

    for (const context of props.terminalContexts) {
      inlineNodes.push(
        <UserMessageTerminalContextInlineLabel
          key={`context:${context.header}`}
          context={context}
        />,
      );
      inlineNodes.push(
        <span key={`space:${context.header}`} aria-hidden="true">
          {" "}
        </span>,
      );
    }
    if (props.text.length > 0) {
      inlineNodes.push(
        <UserMessageMentionText key="text" text={props.text} {...props.mentionContext} />,
      );
    } else if (inlinePrefix.length === 0) return null;
    return (
      <div
        data-chat-cite-content
        className="whitespace-pre-wrap wrap-break-word text-sm leading-relaxed text-foreground"
      >
        {inlineNodes}
      </div>
    );
  }

  if (props.text.length === 0) return null;
  return (
    <div
      data-chat-cite-content
      className="whitespace-pre-wrap wrap-break-word text-sm leading-relaxed text-foreground"
    >
      <UserMessageMentionText text={props.text} {...props.mentionContext} />
    </div>
  );
}
