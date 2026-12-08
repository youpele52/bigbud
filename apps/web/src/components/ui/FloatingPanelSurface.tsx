import type { ReactNode } from "react";

import { cn } from "~/lib/utils";

import { SOLID_FLOATING_SURFACE_CLASS_NAME } from "./solidSurface";

/** Shared opaque rounded shell for floating chat panels such as Tasks and Transfers. */
export function FloatingPanelSurface({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "relative flex max-h-[min(28rem,calc(100dvh-15rem))] w-full flex-col overflow-hidden rounded-[24px] border border-border/80 text-card-foreground shadow-[0_18px_54px_rgba(0,0,0,0.24)]",
        SOLID_FLOATING_SURFACE_CLASS_NAME,
        className,
      )}
    >
      {children}
    </div>
  );
}
