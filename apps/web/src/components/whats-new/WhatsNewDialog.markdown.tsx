import { ArrowUpRightIcon } from "lucide-react";
import type { MouseEvent } from "react";
import ReactMarkdown, { type Components } from "react-markdown";

import { cn } from "~/lib/utils";
import { openLinkFromWhatsNew } from "./WhatsNewDialog.actions";

const ALLOWED_ELEMENTS = ["p", "strong", "em", "ul", "ol", "li", "code", "a"];

const COMPONENTS: Components = {
  a({ href, children }) {
    // The URL filter leaves an empty address for unsafe links; keep only their text.
    if (!href) return <>{children}</>;
    const activate = (event: MouseEvent<HTMLAnchorElement>) => {
      if (event.type === "auxclick" && event.button !== 1) return;
      event.preventDefault();
      openLinkFromWhatsNew(href);
    };
    return (
      <a href={href} onClick={activate} onAuxClick={activate}>
        <ArrowUpRightIcon className="me-0.5 inline size-3" aria-hidden="true" />
        {children}
      </a>
    );
  },
};

/** Release-note text only: no raw HTML, images or the chat renderer's file links. */
export function WhatsNewMarkdown({ text, className }: { text: string; className?: string }) {
  return (
    <div className={cn("chat-markdown text-sm leading-relaxed", className)}>
      <ReactMarkdown
        allowedElements={ALLOWED_ELEMENTS}
        unwrapDisallowed
        skipHtml
        components={COMPONENTS}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}
