import { FolderLibraryIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ArrowLeftIcon, ArrowRightIcon } from "lucide-react";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { Menu, MenuPopup, MenuRadioGroup, MenuRadioItem } from "../ui/menu";
import { recentFilePaths } from "../../stores/files/filesPanel.history";
import { useFilesPanelStore } from "../../stores/files/filesPanel.store";
import { Button } from "../ui/button";

export const FilePreviewHistoryWorkspace = createContext<string | null>(null);

function selectFile(key: string, path: string) {
  const current = useFilesPanelStore.getState();
  const latest = current.histories[key];
  if (
    !path ||
    current.workspaceKey !== key ||
    !latest ||
    !recentFilePaths(latest).includes(path) ||
    current.previewPath === path
  )
    return;
  const index = latest.entries.map((entry) => entry.path).lastIndexOf(path);
  if (index >= 0) current.moveHistory(index - latest.index);
  else current.openPreview({ path, position: null, scrollTop: null });
}

export function FilePreviewHistoryButton(
  props: { recent: true } | { recent?: false; back?: boolean; canStep: boolean; step: () => void },
) {
  const key = useContext(FilePreviewHistoryWorkspace);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const held = useRef(false);
  const label = props.recent ? "Recent files" : props.back ? "Back" : "Forward";
  const clear = () => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => clear, [key]);
  const anchor = useRef<HTMLButtonElement>(null);
  const [openedFor, setOpenedFor] = useState<string | null>(null);
  const history = useFilesPanelStore((state) =>
    key && state.workspaceKey === key ? state.histories[key] : undefined,
  );
  const currentPath = useFilesPanelStore((state) => state.previewPath);
  const open = !!history && !!key && openedFor === key;
  // A workspace switch dismisses the menu; returning must not reopen it.
  if (openedFor !== null && !open) setOpenedFor(null);
  function menu() {
    clear();
    if (history && recentFilePaths(history).length) setOpenedFor(key);
  }
  return (
    <Menu
      open={open}
      onOpenChange={(next) => {
        if (!next) setOpenedFor(null);
      }}
    >
      {props.recent ? (
        <Tooltip disabled={open}>
          <TooltipTrigger
            render={
              <Button
                ref={anchor}
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={label}
                aria-haspopup="menu"
                aria-expanded={open}
                disabled={!history || !recentFilePaths(history).length}
                onClick={() => (open ? setOpenedFor(null) : menu())}
              >
                <HugeiconsIcon
                  icon={FolderLibraryIcon}
                  size={16}
                  strokeWidth={1.5}
                  className="size-4"
                  aria-hidden="true"
                />
              </Button>
            }
          />
          <TooltipPopup side="bottom">{label}</TooltipPopup>
        </Tooltip>
      ) : (
        <Button
          ref={anchor}
          aria-expanded={open}
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={label}
          title={key ? `${label} · Hold to show recently viewed files` : label}
          aria-haspopup={key ? "menu" : undefined}
          disabled={!key && !props.canStep}
          className={!props.canStep ? "text-muted-foreground/50" : undefined}
          onPointerDown={(event) => {
            clear();
            held.current = false;
            if (!key || event.button !== 0 || !event.isPrimary) return;
            timer.current = setTimeout(() => {
              held.current = true;
              menu();
            }, 450);
          }}
          onPointerUp={clear}
          onPointerCancel={clear}
          onPointerLeave={clear}
          onBlur={clear}
          onClick={(event) => {
            if (props.canStep && (!held.current || event.detail === 0)) props.step();
            held.current = false;
          }}
          onContextMenu={(event) => {
            if (key) {
              event.preventDefault();
              event.stopPropagation();
              if (!held.current) menu();
            }
          }}
          onKeyDown={(event) => {
            if (key && event.key === "ArrowDown") {
              event.preventDefault();
              menu();
            }
          }}
        >
          {props.back ? <ArrowLeftIcon /> : <ArrowRightIcon />}
        </Button>
      )}
      {open && (
        <MenuPopup
          anchor={anchor}
          side="bottom"
          align="start"
          sideOffset={2}
          finalFocus={anchor}
          aria-label="Recently viewed files"
          className="max-w-[min(32rem,95vw)]"
        >
          <MenuRadioGroup value={currentPath ?? ""} onValueChange={(path) => selectFile(key, path)}>
            {recentFilePaths(history).map((path) => (
              <MenuRadioItem key={path} value={path} title={path} className="text-sm" closeOnClick>
                <span className="block truncate">{path}</span>
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuPopup>
      )}
    </Menu>
  );
}
