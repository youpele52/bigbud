import { cn } from "../../../lib/utils";
import { Button } from "../../ui/button";
import { useExpandableText } from "../common/useExpandableText";

/** The full requested action, clamped with a toggle only when it overflows its box. */
export function PendingApprovalRequestedAction({ action }: { readonly action: string }) {
  const { textRef, expanded, canExpand, toggle } = useExpandableText<HTMLPreElement>(action);

  return (
    <div className="mt-2.5">
      <p className="mb-1 text-xs font-medium text-muted-foreground">Requested action</p>
      <pre
        ref={textRef}
        className={cn(
          "overflow-auto rounded-xl border border-border/70 bg-muted/24 p-3 font-mono text-xs whitespace-pre-wrap break-words text-foreground",
          !expanded && "max-h-48",
        )}
      >
        {action}
      </pre>
      {canExpand ? (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="mt-1"
          aria-expanded={expanded}
          onClick={toggle}
        >
          {expanded ? "Show less" : "Show full request"}
        </Button>
      ) : null}
    </div>
  );
}
