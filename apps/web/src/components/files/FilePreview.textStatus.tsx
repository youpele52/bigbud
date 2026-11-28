import type { ProjectFileTextFormat } from "@bigbud/contracts/workspace/project";
import { InfoIcon } from "lucide-react";

const ENCODING_NAMES: Record<string, string> = {
  "utf-8": "UTF-8",
  "utf-16le": "UTF-16 LE",
  "utf-16be": "UTF-16 BE",
  "utf-32le": "UTF-32 LE",
  "utf-32be": "UTF-32 BE",
  shift_jis: "Shift_JIS",
  "euc-jp": "EUC-JP",
  "windows-1252": "Windows-1252",
};

const LINE_ENDING_NAMES: Record<ProjectFileTextFormat["lineEnding"], string | null> = {
  lf: "LF",
  crlf: "CRLF",
  cr: "CR",
  mixed: "Mixed line endings",
  none: null,
};

/** `UTF-8 · LF`, `UTF-16 LE with BOM · CRLF`, `Shift_JIS · Mixed line endings`. */
export function describeTextFormat(format: ProjectFileTextFormat): string {
  const encoding = ENCODING_NAMES[format.encoding] ?? format.encoding.toUpperCase();
  const lineEnding = LINE_ENDING_NAMES[format.lineEnding];
  return [`${encoding}${format.bom ? " with BOM" : ""}`, lineEnding]
    .filter((part) => part !== null)
    .join(" · ");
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

/** Replaces the text view for a file that has none to show (binary, unknown encoding). */
export function FilePreviewUnreadable({ message }: { readonly message: string }) {
  return (
    <div className="flex gap-2 p-3 text-sm text-muted-foreground" role="status">
      <InfoIcon className="mt-0.5 size-4 shrink-0" />
      <span>{message}</span>
    </div>
  );
}
