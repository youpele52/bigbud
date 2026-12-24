import type { ComponentProps, ReactNode } from "react";

import { cn } from "~/lib/utils";

/** Titled inline card in the chat column: rendered visuals and pending questions share it. */
export function ChatInlineCard({
  header,
  className,
  headerClassName,
  children,
  ...sectionProps
}: Omit<ComponentProps<"section">, "title"> & {
  readonly header: ReactNode;
  readonly headerClassName?: string;
}) {
  return (
    <section
      className={cn("overflow-hidden rounded-lg border border-border bg-card", className)}
      {...sectionProps}
    >
      <div className={cn("border-b border-border px-4 py-2 text-sm font-medium", headerClassName)}>
        {header}
      </div>
      {children}
    </section>
  );
}
