import type { ProjectFileTextFormat } from "@bigbud/contracts/workspace/project";
import type { ProjectFileReopenEncoding } from "@bigbud/contracts/workspace/projectReadPreview";
import { ChevronDownIcon } from "lucide-react";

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
import { describeTextFormat } from "./FilePreview.textStatus";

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
}: FilePreviewEncodingMenuProps) {
  const label =
    variant === "button"
      ? "Reopen with encoding…"
      : format
        ? describeTextFormat(format)
        : "Unknown encoding";
  return (
    <Menu>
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
        aria-label={variant === "button" ? undefined : `Encoding: ${label}. Reopen with encoding…`}
        data-file-text-format
      >
        {label}
        {variant === "status" ? <ChevronDownIcon className="size-3 opacity-70" /> : null}
      </MenuTrigger>
      <MenuPopup align="end" side="bottom" className="max-h-80 min-w-56 overflow-y-auto">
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
