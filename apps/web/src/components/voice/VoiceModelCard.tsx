import { ExternalLinkIcon, Trash2Icon } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";

import { DownloadProgress } from "../common/DownloadProgress";
import { Button } from "../ui/button";

export function VoiceModelCard({
  children,
  highlight = false,
}: {
  children: ReactNode;
  highlight?: boolean;
}) {
  return (
    <article
      className={`flex flex-col gap-3 p-4 sm:flex-row sm:items-start sm:justify-between ${highlight ? "rounded-xl border border-blue-500/30 bg-blue-500/5" : ""}`}
    >
      {children}
    </article>
  );
}
export function ModelBadge({ children, tone }: { children: string; tone: "blue" | "amber" }) {
  const classes =
    tone === "blue"
      ? "bg-blue-500/10 text-blue-600 dark:text-blue-400"
      : "bg-amber-500/10 text-amber-600 dark:text-amber-400";
  return <span className={`rounded-full px-2 py-0.5 text-xs ${classes}`}>{children}</span>;
}

/** Green install state shared by the speech to text and text to speech catalogs. */
export function ModelInstallStatus({
  active,
  external,
  managedBy,
}: {
  active: boolean;
  external: boolean;
  /** Replaces "Installed" for models the operating system provides. */
  managedBy?: string | undefined;
}) {
  const place = external ? " · Local folder" : "";
  return (
    <span className="text-xs text-green-600 dark:text-green-400">
      {active ? `In use${place}` : (managedBy ?? `Installed${place}`)}
    </span>
  );
}

/** The app's download bar at half the card's text width, or all of it when the card is narrow. */
export function ModelDownloadProgress({
  name,
  received,
  total,
  verifying = false,
  formatBytes,
}: {
  name: string;
  received: number;
  total: number;
  verifying?: boolean;
  formatBytes: (bytes: number) => string;
}) {
  // Installs managed by macOS report no byte counts.
  const hasSize = !verifying && (received > 0 || total > 0);
  const size = total > 0 ? ` of ${formatBytes(total)}` : "";
  return (
    <div className="@container">
      <div className="-mx-2 @sm:w-[calc(50%+1rem)]">
        <DownloadProgress
          label={`${verifying ? "Verifying" : "Downloading"} ${name}`}
          percent={!verifying && total > 0 ? (100 * received) / total : null}
          detail={hasSize ? `${formatBytes(received)}${size}` : undefined}
        />
      </div>
    </div>
  );
}

/** Deletes a downloaded model after confirming, saying so when it is the one in use. */
export function ModelDeleteButton({
  name,
  active,
  afterwards,
  disabled,
  onDelete,
}: {
  name: string;
  active: boolean;
  /** What happens once the model in use is gone. */
  afterwards: string;
  disabled: boolean;
  onDelete: () => void;
}) {
  return (
    <Button
      size="xs"
      variant="ghost"
      className="text-destructive [:hover,:active,[data-pressed]]:text-destructive"
      disabled={disabled}
      aria-label={`Delete ${name}`}
      onClick={() => {
        const detail = active ? ` It is in use now. ${afterwards}` : "";
        if (window.confirm(`Delete the downloaded files for “${name}”?${detail}`)) onDelete();
      }}
    >
      <Trash2Icon className="size-3.5" />
      Delete
    </Button>
  );
}

export function ModelSource({ url }: { url: string }) {
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      className="inline-flex items-center gap-1 text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
    >
      Model source <ExternalLinkIcon className="size-3" />
    </a>
  );
}
export function ModelBrowser({
  label,
  open,
  children,
}: {
  label: string;
  open: boolean;
  children: ReactNode;
}) {
  const details = useRef<HTMLDetailsElement>(null);
  // Reveal progress without hiding the next action when the download finishes.
  useEffect(() => {
    if (open && details.current) details.current.open = true;
  }, [open]);
  return (
    <details ref={details} className="divide-y rounded-xl border">
      <summary className="cursor-pointer px-4 py-3 text-sm font-medium">{label}</summary>
      {children}
    </details>
  );
}
