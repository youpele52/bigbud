import type { SshErrorDetails } from "@bigbud/contracts/server/server.sshErrorDetails";
import { CheckIcon, CopyIcon } from "lucide-react";

import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { cn } from "~/lib/utils";

import { ActivityAccordion } from "../chat/common/ActivityAccordion";
import { Button } from "../ui/button";
import { formatSshErrorDetailsText, sshErrorDetailRows } from "./SshErrorDetails.logic";

interface SshErrorDetailsDisclosureProps {
  readonly details: SshErrorDetails | null | undefined;
  /** The prompt's or failure's target, when the details do not name it. */
  readonly executionTargetId?: string | null | undefined;
  /** Starts expanded (the "Show details" dialog); collapsed everywhere else. */
  readonly defaultOpen?: boolean;
  /** Renders nothing when only the target would show: the dialog's header already names it. */
  readonly hideTargetOnly?: boolean;
  readonly className?: string;
}

/**
 * The specifics of an SSH prompt or failure (target, key path, raw SSH output) in a collapsed
 * "Details" disclosure under a short, neutral headline. Renders nothing without specifics.
 */
export function SshErrorDetailsDisclosure({
  details,
  executionTargetId,
  defaultOpen = false,
  hideTargetOnly = false,
  className,
}: SshErrorDetailsDisclosureProps) {
  const rows = sshErrorDetailRows(details, executionTargetId, { hideTargetOnly });
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  if (rows.length === 0) return null;
  return (
    <ActivityAccordion
      title="Details"
      variant="compact"
      className={cn("mt-1", className)}
      panelClassName="pt-2"
      data-testid="ssh-error-details"
      {...(defaultOpen ? { open: true } : {})}
    >
      <div className="relative rounded-md border bg-muted/40 p-2 pr-9 text-xs">
        <dl className="space-y-1.5">
          {rows.map((row) => (
            <div key={row.label} className="min-w-0">
              <dt className="text-muted-foreground">{row.label}</dt>
              <dd
                className={cn(
                  "min-w-0 font-mono text-xs text-foreground",
                  row.block
                    ? "max-h-40 overflow-y-auto whitespace-pre-wrap break-all"
                    : "break-all",
                )}
              >
                {row.value}
              </dd>
            </div>
          ))}
        </dl>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          className="absolute top-1 right-1"
          title="Copy details"
          aria-label="Copy details"
          onClick={() => copyToClipboard(formatSshErrorDetailsText(rows))}
        >
          {isCopied ? (
            <CheckIcon className="size-3 text-success" />
          ) : (
            <CopyIcon className="size-3" />
          )}
        </Button>
      </div>
    </ActivityAccordion>
  );
}
