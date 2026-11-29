import type { ProjectFileTextFormat } from "@bigbud/contracts/workspace/project";
import type { ProjectFileReopenEncoding } from "@bigbud/contracts/workspace/projectReadPreview";
import { ChevronDownIcon } from "lucide-react";
import { useRef } from "react";

import { Button } from "../ui/button";
import {
  Menu,
  MenuGroup,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { ENCODING_NAMES, REOPEN_ENCODINGS } from "./FilePreview.encoding.logic";
import { describeTextFormat, describeUnusualLineEnding } from "./FilePreview.textStatus";

const AUTOMATIC = "automatic";

interface FilePreviewEncodingMenuProps {
  /** The shown text's encoding, BOM and line endings; null when nothing could be decoded. */
  readonly format: ProjectFileTextFormat | null;
  /** The encoding the user chose, or undefined for detection. */
  readonly chosen: ProjectFileReopenEncoding | undefined;
  /** Why reopening is unavailable right now (unsaved edits), or null. */
  readonly blockedReason: string | null;
  readonly onReopen: (encoding: ProjectFileReopenEncoding | undefined) => void;
  /** `status`: the header's status line; `button`: an action under an unreadable notice. */
  readonly variant?: "status" | "button";
  /**
   * False for a clean UTF-8 file: no encoding is shown (only CRLF/CR/mixed line endings, as
   * plain text) and the choices open only from the context menu.
   */
  readonly attention?: boolean;
  /** Controlled open state, so the preview's context menu can open the choices too. */
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  /** Where the context menu opened the choices; a clean file's popup anchors there. */
  readonly openedAt?: { readonly x: number; readonly y: number } | null;
}

/** A zero-size anchor at a viewport point (the right-click position). */
function pointAnchor(at: { readonly x: number; readonly y: number }) {
  return { getBoundingClientRect: () => new DOMRect(at.x, at.y, 0, 0) };
}

/** Closing a menu opened from the context menu returns focus to the preview itself. */
function previewRoot(element: HTMLElement | null): HTMLElement | null {
  return element?.closest<HTMLElement>("[data-file-preview-search-focus]") ?? null;
}

/**
 * E4d: the header's encoding status (`Shift_JIS · CRLF`) is also the "Reopen with encoding…"
 * menu. The server decodes strictly with the chosen encoding; the text is editable only when
 * it saves back byte for byte, otherwise it opens read only with the reason.
 */
export function FilePreviewEncodingMenu({
  format,
  chosen,
  blockedReason,
  onReopen,
  variant = "status",
  attention = true,
  open,
  onOpenChange,
  openedAt = null,
}: FilePreviewEncodingMenuProps) {
  const anchorRef = useRef<HTMLSpanElement>(null);
  const label =
    variant === "button"
      ? "Reopen with encoding…"
      : format
        ? describeTextFormat(format)
        : "Unknown encoding";
  const plain = variant === "status" && !attention;
  return (
    <Menu
      {...(open === undefined ? {} : { open })}
      onOpenChange={(next: boolean) => {
        onOpenChange?.(next);
        // Base UI returns focus to a tabbable element only, so a clean file's menu (no trigger)
        // hands focus back to the preview root itself.
        if (plain && !next) {
          const root = previewRoot(anchorRef.current);
          setTimeout(() => root?.focus({ preventScroll: true }), 0);
        }
      }}
    >
      {plain ? (
        <span
          ref={anchorRef}
          className="px-1 text-xs whitespace-nowrap text-muted-foreground empty:px-0"
          data-file-text-format
        >
          {format ? describeUnusualLineEnding(format) : null}
        </span>
      ) : (
        <MenuTrigger
          render={
            variant === "button" ? (
              <Button size="xs" variant="outline" />
            ) : (
              <button
                type="button"
                className="inline-flex items-center gap-0.5 rounded-sm px-1 text-xs whitespace-nowrap text-muted-foreground hover:bg-accent hover:text-foreground"
              />
            )
          }
          aria-label={
            variant === "button" ? undefined : `Encoding: ${label}. Reopen with encoding…`
          }
          data-file-text-format
        >
          {label}
          {variant === "status" ? <ChevronDownIcon className="size-3 opacity-70" /> : null}
        </MenuTrigger>
      )}
      <MenuPopup
        {...(plain
          ? {
              anchor: openedAt ? pointAnchor(openedAt) : anchorRef,
              finalFocus: false,
            }
          : {})}
        align="end"
        side="bottom"
        className="max-h-80 min-w-56 overflow-y-auto"
      >
        <MenuGroup>
          <div className="px-2 py-1 text-xs font-medium text-muted-foreground">
            Reopen with encoding
          </div>
          {blockedReason ? (
            <div className="max-w-64 px-2 pb-1 text-xs text-amber-700 dark:text-amber-300">
              {blockedReason}
            </div>
          ) : null}
          {chosen ? (
            <>
              <MenuItem
                className="text-sm"
                disabled={blockedReason !== null}
                onClick={() => onReopen(undefined)}
              >
                Detect automatically
              </MenuItem>
              <MenuSeparator />
            </>
          ) : null}
          <MenuRadioGroup
            value={chosen ?? AUTOMATIC}
            onValueChange={(value) => {
              if (value !== AUTOMATIC) onReopen(value as ProjectFileReopenEncoding);
            }}
          >
            {REOPEN_ENCODINGS.map((encoding) => (
              <MenuRadioItem
                key={encoding}
                value={encoding}
                className="text-sm"
                disabled={blockedReason !== null}
              >
                {ENCODING_NAMES[encoding] ?? encoding}
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuGroup>
      </MenuPopup>
    </Menu>
  );
}
