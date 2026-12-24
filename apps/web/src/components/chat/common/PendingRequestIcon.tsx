import { BubbleChatQuestionIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";

import { cn } from "~/lib/utils";

/** The amber "needs you" icon shared by pending questions and permission requests. */
export function PendingRequestIcon({
  size = 14,
  className,
  breathe = false,
}: {
  readonly size?: number;
  readonly className?: string;
  readonly breathe?: boolean;
}) {
  return (
    <HugeiconsIcon
      aria-hidden="true"
      icon={BubbleChatQuestionIcon}
      size={size}
      className={cn(
        "shrink-0 text-warning",
        breathe && "animate-breathe motion-reduce:animate-none",
        className,
      )}
    />
  );
}
