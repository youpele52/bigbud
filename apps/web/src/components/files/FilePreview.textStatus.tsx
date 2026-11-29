import type { ProjectFileTextFormat } from "@bigbud/contracts/workspace/project";
import { InfoIcon } from "lucide-react";
import type { ReactNode } from "react";

import { shortEncodingName } from "./FilePreview.encoding.logic";

const LINE_ENDING_NAMES: Record<ProjectFileTextFormat["lineEnding"], string | null> = {
  lf: "LF",
  crlf: "CRLF",
  cr: "CR",
  mixed: "Mixed line endings",
  none: null,
};

/** `UTF-8 · LF`, `UTF-16 LE with BOM · CRLF`, `Shift_JIS · Mixed line endings`. */
export function describeTextFormat(format: ProjectFileTextFormat): string {
  const encoding = shortEncodingName(format.encoding);
  const lineEnding = LINE_ENDING_NAMES[format.lineEnding];
  return [`${encoding}${format.bom ? " with BOM" : ""}`, lineEnding]
    .filter((part) => part !== null)
    .join(" · ");
}

/**
 * A clean UTF-8 file's header status: nothing for a plain LF file; otherwise only what is worth
 * noticing — a byte order mark (`UTF-8 with BOM`, which can trip scripts and parsers) and
 * unusual line endings (`CRLF`, `CR`, `Mixed line endings`).
 */
export function describeCleanTextStatus(format: ProjectFileTextFormat): string | null {
  const parts = [
    format.bom ? "UTF-8 with BOM" : null,
    format.lineEnding === "lf" ? null : LINE_ENDING_NAMES[format.lineEnding],
  ].filter((part): part is string => part !== null);
  return parts.length > 0 ? parts.join(" · ") : null;
}

/** The file's encoding and line endings, in the preview header's status area. */
export function FilePreviewTextFormat({
  format,
}: {
  readonly format: ProjectFileTextFormat | null;
}) {
  if (!format) return null;
  return (
    <span className="text-xs whitespace-nowrap text-muted-foreground" data-file-text-format>
      {describeTextFormat(format)}
    </span>
  );
}

/**
 * Replaces the text view for a file that has none to show (binary, unknown encoding);
 * `action` offers a way out, such as "Reopen with encoding…".
 */
export function FilePreviewUnreadable({
  message,
  action,
}: {
  readonly message: string;
  readonly action?: ReactNode;
}) {
  return (
    <div className="flex gap-2 p-3 text-sm text-muted-foreground" role="status">
      <InfoIcon className="mt-0.5 size-4 shrink-0" />
      <div className="flex min-w-0 flex-col items-start gap-2">
        <span>{message}</span>
        {action}
      </div>
    </div>
  );
}
