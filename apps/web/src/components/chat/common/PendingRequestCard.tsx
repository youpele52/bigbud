import type { ComponentProps, ReactNode } from "react";

import { cn } from "~/lib/utils";

import { ChatInlineCard } from "./ChatInlineCard";
import { PendingRequestIcon } from "./PendingRequestIcon";

const HEADER_CLASS_NAME = "flex min-h-6 items-center gap-2 border-border/65 bg-muted/20 py-2.5";

/** Inline card for something the agent is waiting on: a question or a permission request. */
export function PendingRequestCard({
  title,
  headerEnd,
  className,
  children,
  ...sectionProps
}: Omit<ComponentProps<"section">, "title"> & {
  readonly title: string;
  readonly headerEnd?: ReactNode;
}) {
  return (
    <ChatInlineCard
      {...sectionProps}
      className={cn("min-w-0 rounded-(--card-surface-radius)", className)}
      headerClassName={HEADER_CLASS_NAME}
      header={
        <>
          <span>{title}</span>
          <PendingRequestIcon />
          {headerEnd ? <span className="ml-auto flex items-center gap-2">{headerEnd}</span> : null}
        </>
      }
    >
      {children}
    </ChatInlineCard>
  );
}

export function PendingRequestCardBody({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("px-4 pt-3 pb-3.5", className)} {...props} />;
}

export function PendingRequestCardFooter({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("mt-2.5 flex flex-wrap justify-end gap-2", className)} {...props} />;
}
