import { ArrowDataTransferVerticalIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  createContext,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import type { TransferSnapshot } from "@bigbud/contracts/transfer/transfer.schema.ts";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { MenuItem } from "../ui/menu";
import { TransferPanel } from "./TransferPanel";

const activeStates = new Set<TransferSnapshot["state"]>([
  "queued",
  "scanning",
  "running",
  "finalizing",
  "cancelling",
]);
const TrayContext = createContext<{
  active: boolean;
  menuButton: RefObject<HTMLButtonElement | null>;
  openFromMenu: () => void;
} | null>(null);

export function useTransferTrayMenu() {
  return useContext(TrayContext);
}

function TransferIcon({ active }: { active: boolean }) {
  return (
    <HugeiconsIcon
      icon={ArrowDataTransferVerticalIcon}
      aria-hidden="true"
      className={
        active
          ? "size-4 text-info [&>path:last-of-type]:stroke-destructive motion-safe:animate-breathe drop-shadow-[0_0_2px_var(--info)]"
          : "size-4"
      }
    />
  );
}

export function TransferTrayMenuItem() {
  const tray = useTransferTrayMenu();
  return (
    tray && (
      <MenuItem onClick={tray.openFromMenu}>
        <TransferIcon active={tray.active} />
        Transfers
      </MenuItem>
    )
  );
}

export function HeaderTransferTray({
  snapshots,
  children,
}: {
  snapshots: readonly TransferSnapshot[];
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [fromMenu, setFromMenu] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const shortcut = useRef<HTMLButtonElement>(null);
  const activeCount = snapshots.filter(({ state }) => activeStates.has(state)).length;
  const active = activeCount > 0;
  const anchor = fromMenu || !active ? menuButton : shortcut;
  const menu = useMemo(
    () => ({
      active,
      menuButton,
      openFromMenu: () => {
        setFromMenu(true);
        setOpen(true);
      },
    }),
    [active],
  );
  return (
    <TrayContext.Provider value={menu}>
      <Popover
        open={open}
        onOpenChange={(next) => {
          if (next) setFromMenu(false);
          setOpen(next);
        }}
      >
        {activeCount > 0 && (
          <PopoverTrigger
            render={
              <Button
                ref={shortcut}
                aria-label="Transfers"
                className="relative shrink-0"
                size="xs"
                variant="toolbar"
              >
                <TransferIcon active />
                <span className="absolute -right-1 -top-1 min-w-4 rounded-full bg-primary px-1 text-[10px] leading-4 text-primary-foreground">
                  {activeCount}
                </span>
              </Button>
            }
          />
        )}
        <PopoverPopup
          anchor={anchor}
          finalFocus={anchor}
          align="end"
          className="w-80 border-0 bg-transparent p-0 shadow-none before:hidden [&>[data-slot=popover-viewport]]:overflow-visible [&>[data-slot=popover-viewport]]:p-0"
        >
          <TransferPanel onClose={() => setOpen(false)} />
        </PopoverPopup>
      </Popover>
      {children}
    </TrayContext.Provider>
  );
}
