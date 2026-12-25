import { useState, type ComponentType, type ReactNode } from "react";

import { cn } from "./cn";

/**
 * Empty conversation presentation; eligibility and greeting selection stay with each host.
 * `moment` renders in an absolutely positioned layer centred on the logo, so the logo, greeting
 * and composer never shift; `faded` fades its effect and ornament (not its banner).
 */
export function ChatGreetingSurface({
  Logo,
  greeting = null,
  shimmer = false,
  moment = null,
  faded = false,
  className,
}: {
  Logo: ComponentType<{ className?: string }>;
  greeting?: string | null;
  shimmer?: boolean;
  moment?: ReactNode;
  faded?: boolean;
  className?: string;
}) {
  const [shimmerFinished, setShimmerFinished] = useState(false);
  const isShimmering = shimmer && !shimmerFinished;
  return (
    <div
      onAnimationEnd={() => setShimmerFinished(true)}
      className={cn(
        "relative isolate",
        greeting
          ? "grid h-full min-h-fit min-w-0 grid-rows-[1fr_auto_1fr] justify-items-center"
          : "flex h-full items-center justify-center",
        className,
      )}
    >
      {moment != null && moment !== false ? (
        // Behind the logo and copy; its own animations never end the greeting shimmer.
        <div
          data-chat-greeting-moment="true"
          data-moment-faded={faded ? "true" : undefined}
          onAnimationEnd={(event) => event.stopPropagation()}
          className="pointer-events-none absolute inset-0 -z-10"
        >
          {moment}
        </div>
      ) : null}
      <Logo
        className={`row-start-2 size-8! opacity-70 ${isShimmering ? "chat-greeting-mark-shimmer" : ""}`}
      />
      {greeting ? (
        <p
          data-chat-greeting-copy="true"
          className={`row-start-3 w-full max-w-2xl self-start px-4 pt-7 text-center text-2xl leading-snug font-thin text-foreground [overflow-wrap:anywhere] ${isShimmering ? "shimmer chat-greeting-message-shimmer" : ""}`}
        >
          {greeting}
        </p>
      ) : null}
    </div>
  );
}
