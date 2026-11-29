import type { ProjectFileReopenEncoding } from "@bigbud/contracts/workspace/projectReadPreview";

/** Display names for every encoding a preview can report or "Reopen with encoding…" offers. */
export const ENCODING_NAMES: Record<string, string> = {
  "utf-8": "UTF-8",
  "utf-16le": "UTF-16 LE",
  "utf-16be": "UTF-16 BE",
  "utf-32le": "UTF-32 LE",
  "utf-32be": "UTF-32 BE",
  "windows-1252": "Western (Windows-1252)",
  "iso-8859-15": "Western (ISO-8859-15)",
  macintosh: "Western (Mac Roman)",
  "windows-1250": "Central European (Windows-1250)",
  "iso-8859-2": "Central European (ISO-8859-2)",
  "windows-1251": "Cyrillic (Windows-1251)",
  "koi8-r": "Cyrillic (KOI8-R)",
  "koi8-u": "Cyrillic (KOI8-U)",
  "iso-8859-5": "Cyrillic (ISO-8859-5)",
  ibm866: "Cyrillic (CP866)",
  "windows-1253": "Greek (Windows-1253)",
  "iso-8859-7": "Greek (ISO-8859-7)",
  "windows-1254": "Turkish (Windows-1254)",
  "windows-1255": "Hebrew (Windows-1255)",
  "windows-1256": "Arabic (Windows-1256)",
  "windows-1257": "Baltic (Windows-1257)",
  "windows-1258": "Vietnamese (Windows-1258)",
  "windows-874": "Thai (Windows-874)",
  shift_jis: "Japanese (Shift_JIS)",
  "euc-jp": "Japanese (EUC-JP)",
  gbk: "Chinese Simplified (GBK)",
  gb18030: "Chinese Simplified (GB18030)",
  big5: "Chinese Traditional (Big5)",
  "euc-kr": "Korean (EUC-KR)",
};

/** The short form the status line uses (`Shift_JIS`, `Windows-1251`, `UTF-8`). */
export function shortEncodingName(encoding: string): string {
  const name = ENCODING_NAMES[encoding];
  if (!name) return encoding.toUpperCase();
  return /\(([^)]+)\)$/.exec(name)?.[1] ?? name;
}

/** "Reopen with encoding…" choices, in menu order. */
export const REOPEN_ENCODINGS: readonly ProjectFileReopenEncoding[] = [
  "utf-8",
  "utf-16le",
  "utf-16be",
  "utf-32le",
  "utf-32be",
  "windows-1252",
  "iso-8859-15",
  "macintosh",
  "windows-1250",
  "iso-8859-2",
  "windows-1251",
  "koi8-r",
  "koi8-u",
  "iso-8859-5",
  "ibm866",
  "windows-1253",
  "iso-8859-7",
  "windows-1254",
  "windows-1255",
  "windows-1256",
  "windows-1257",
  "windows-1258",
  "windows-874",
  "shift_jis",
  "euc-jp",
  "gbk",
  "gb18030",
  "big5",
  "euc-kr",
];

/** Read-only reasons that mean "pick an encoding": nothing could be shown in the chosen one. */
export function offersEncodingChoice(reason: string | null | undefined): boolean {
  return reason === "encodingUnknown" || reason === "encodingInvalid";
}

/**
 * Whether the header's encoding status is the "Reopen with encoding…" menu rather than plain
 * text: anything but a clean, lossless, auto-detected UTF-8 decode needs the user's attention.
 */
export function encodingNeedsAttention(
  format: { readonly encoding: string; readonly lossless?: boolean | undefined } | null,
  chosen: ProjectFileReopenEncoding | undefined,
  readOnlyReason?: string | null,
): boolean {
  if (chosen !== undefined || offersEncodingChoice(readOnlyReason)) return true;
  if (!format) return true;
  return format.encoding !== "utf-8" || format.lossless === false;
}
