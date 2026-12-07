import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleRowTrigger } from "../ui/collapsible";
import { removeHostTransferFiles } from "./removeHostTransferFiles";

export function TransferStorage({ targets }: { targets: readonly string[] }) {
  return (
    <Collapsible className="mt-1 border-t pt-2">
      <CollapsibleRowTrigger className="w-full text-xs text-muted-foreground hover:text-foreground">
        Transfer storage
      </CollapsibleRowTrigger>
      <CollapsiblePanel>
        <div className="max-h-32 space-y-1 overflow-y-auto pt-1 pl-5">
          <p className="text-xs text-muted-foreground">
            Only transfer staging files are removed; published files are kept.
          </p>
          {targets.map((targetId) => (
            <Button
              key={targetId}
              size="xs"
              variant="ghost"
              className="w-full min-w-0 justify-start"
              title={targetId}
              aria-label={`Remove bigbud transfer files on ${targetId}`}
              onClick={() => void removeHostTransferFiles(targetId)}
            >
              <span className="truncate">Clean up {targetId}</span>
            </Button>
          ))}
        </div>
      </CollapsiblePanel>
    </Collapsible>
  );
}
