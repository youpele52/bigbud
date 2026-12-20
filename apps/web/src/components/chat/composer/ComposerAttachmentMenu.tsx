import { createContext, memo, type ReactNode, useContext } from "react";
import { PaperclipIcon, PlusIcon, DumbbellIcon, BookOpenIcon } from "lucide-react";
import { AiIcon } from "../../AiIcon";
import { Button } from "../../ui/button";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuTrigger,
  MenuSub,
  MenuSubTrigger,
  MenuSubPopup,
} from "../../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../ui/tooltip";

import type { WorkspaceReferenceEntry } from "~/rpc/workspaceAccess";

export const WorkspaceReferenceContext = createContext<{
  entries: readonly WorkspaceReferenceEntry[];
  draft?: boolean;
  openCatalog?: () => void;
  attach: (entry: WorkspaceReferenceEntry) => void;
} | null>(null);

export const ComposerAttachmentMenu = memo(function ComposerAttachmentMenu(props: {
  onAttachFiles: () => void;
  onOpenReadDialog: () => void;
  onCallAgent: () => void;
  onUseSkill: () => void;
  disabled?: boolean;
  showAttachFiles?: boolean;
  showReadDialog?: boolean;
  showCallAgent?: boolean;
  showUseSkill?: boolean;
  isolationItem?: ReactNode;
}) {
  const references = useContext(WorkspaceReferenceContext);
  const showAttachFiles = props.showAttachFiles ?? true;
  const showReadDialog = props.showReadDialog ?? true;
  const showCallAgent = props.showCallAgent ?? true;
  const showUseSkill = props.showUseSkill ?? true;

  return (
    <Menu>
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              render={
                <Button
                  size="sm"
                  variant="ghost"
                  className="shrink-0 px-2 text-muted-foreground/70 hover:text-foreground/80"
                  aria-label="Add attachments, agents, or skills"
                  disabled={props.disabled}
                  type="button"
                >
                  <PlusIcon aria-hidden="true" className="size-4" />
                </Button>
              }
            />
          }
        />
        <TooltipPopup>Add files &amp; more</TooltipPopup>
      </Tooltip>
      <MenuPopup align="end" side="top">
        {showAttachFiles ? (
          <MenuItem onClick={props.onAttachFiles}>
            <PaperclipIcon className="size-4 shrink-0" />
            Add photos and files
          </MenuItem>
        ) : null}
        {showAttachFiles && references?.entries.length ? (
          <MenuSub>
            <MenuSubTrigger>Reference workspace</MenuSubTrigger>
            <MenuSubPopup className="max-h-64 max-w-sm overflow-y-auto">
              <p className="px-2 py-1 text-xs text-muted-foreground">
                References identify a target without granting access.
              </p>
              {references.entries.map((entry) => (
                <MenuItem
                  key={entry.workspace.destinationId}
                  onClick={() => references.attach(entry)}
                >
                  <span className="break-all whitespace-normal">
                    {entry.workspace.hostLabel} · {entry.workspace.kind} · {entry.name}
                    <span className="block text-xs text-muted-foreground">{entry.path}</span>
                  </span>
                </MenuItem>
              ))}
            </MenuSubPopup>
          </MenuSub>
        ) : null}
        {showAttachFiles && references?.openCatalog && !references.draft ? (
          <MenuItem onClick={references.openCatalog}>Reference a project…</MenuItem>
        ) : null}
        {props.isolationItem}
        {showReadDialog ? (
          <MenuItem onClick={props.onOpenReadDialog}>
            <BookOpenIcon className="size-4 shrink-0" />
            Read document or URL
          </MenuItem>
        ) : null}
        {showCallAgent ? (
          <MenuItem onClick={props.onCallAgent}>
            <AiIcon className="size-4 shrink-0" />
            Call agent
          </MenuItem>
        ) : null}
        {showUseSkill ? (
          <MenuItem onClick={props.onUseSkill}>
            <DumbbellIcon className="size-4 shrink-0" />
            Use skill
          </MenuItem>
        ) : null}
      </MenuPopup>
    </Menu>
  );
});
