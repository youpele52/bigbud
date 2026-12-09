import { BigbudLogo } from "../sidebar/SidebarProjectItem";

interface BigbudLoaderProps {
  readonly className?: string;
  readonly label?: string;
}

export function BigbudLoader({ className = "", label = "Loading application" }: BigbudLoaderProps) {
  return (
    <div
      className={`flex h-full min-h-0 w-full min-w-0 items-center justify-center overflow-hidden ${className}`}
      role="status"
      aria-live="polite"
    >
      <div className="flex flex-col items-center justify-center gap-4">
        <BigbudLogo
          decorative
          className="h-7 animate-pulse-slow text-muted-foreground/50 motion-reduce:animate-none"
        />
        <span className="sr-only">{label}</span>
      </div>
    </div>
  );
}
