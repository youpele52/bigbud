import { ArrowDownUp } from "lucide-react";
import { useState } from "react";

import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { TransferPanel } from "./TransferPanel";
import { useTransferSnapshots } from "./transferStore";

const terminalStates = new Set(["done", "doneWithWarnings", "failed", "cancelled", "expired"]);

export function TransferTrayButton() {
  const [open, setOpen] = useState(false);
  const snapshots = useTransferSnapshots();
  const activeCount = snapshots.filter((snapshot) => !terminalStates.has(snapshot.state)).length;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button aria-label="Transfers" className="relative shrink-0" size="xs" variant="toolbar">
            <ArrowDownUp aria-hidden="true" />
            {activeCount > 0 ? (
              <span className="absolute -right-1 -top-1 min-w-4 rounded-full bg-primary px-1 text-[10px] leading-4 text-primary-foreground">
                {activeCount}
              </span>
            ) : null}
          </Button>
        }
      />
      <PopoverPopup align="end" className="w-80 p-0">
        <TransferPanel onClose={() => setOpen(false)} />
      </PopoverPopup>
    </Popover>
  );
}
