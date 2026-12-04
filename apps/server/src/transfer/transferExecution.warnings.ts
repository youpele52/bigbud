import { isUtf8 } from "node:buffer";
import type { TransferWarning } from "@bigbud/contracts/transfer/transfer.schema.ts";
import type { TransferEntry } from "../remote-agent/remoteAgentProtocol.transfer.ts";

const MAX_DETAILS = 100;
const MAX_DISPLAY_LENGTH = 512;
const skippedCodes = new Map([
  [2, "SPECIAL_FILE"],
  [3, "UNSAFE_SYMLINK"],
  [4, "UNREADABLE"],
]);
const messages = new Map([
  ["SPECIAL_FILE", "Skipped: special files cannot be copied."],
  ["UNSAFE_SYMLINK", "Skipped: the link target is outside the transferred tree or is unsafe."],
  ["UNREADABLE", "Skipped: the source could not be read."],
  ["SOURCE_CHANGED", "Skipped: the source changed while it was being copied."],
  ["INTEGRITY_MISMATCH", "Not saved: the contents did not match the source."],
  ["ENTRY_SKIPPED", "The agent skipped this entry."],
  ["TRANSFER_FAILED", "The agent could not save this entry."],
]);

function displayPath(index: number, bytes?: Uint8Array): string {
  const fallback = `Entry #${index + 1}`;
  if (!bytes?.length || bytes.length > 4096) return fallback;
  const path = Buffer.from(bytes).toString("utf8");
  if (/^(?:[/\\]|[a-z]:)/iu.test(path) || path.split(/[\\/]/u).some((part) => part === ".."))
    return fallback;
  const escaped = isUtf8(bytes)
    ? path.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}%\\]/gu, (char) => encodeURIComponent(char))
    : Array.from(bytes, (b) =>
        b >= 32 && b < 127 && b !== 37 && b !== 92
          ? String.fromCharCode(b)
          : `%${b.toString(16).padStart(2, "0").toUpperCase()}`,
      ).join("");
  if (escaped.length <= MAX_DISPLAY_LENGTH) return escaped;
  const suffix = `… (#${index + 1})`;
  return (
    escaped.slice(0, MAX_DISPLAY_LENGTH - suffix.length).replace(/[\uD800-\uDBFF]$/u, "") + suffix
  );
}

export class TransferEntryWarnings {
  private details: ReadonlyArray<TransferWarning> = [];
  private omitted = 0;
  private readonly previousCodes = new Map<string, string>();

  constructor(previous: ReadonlyArray<TransferWarning> = []) {
    for (const warning of previous.slice(0, MAX_DETAILS)) {
      if (warning.entryPath && messages.has(warning.code))
        this.previousCodes.set(warning.entryPath, warning.code);
    }
  }

  record(index: number, state: number, error: string, entry?: TransferEntry): boolean {
    if (state === 1 && !error) return false;
    if (this.details.length >= MAX_DETAILS) {
      this.omitted++;
      return this.omitted === 1;
    }
    const entryPath = displayPath(index, entry?.relativePath);
    let code = messages.has(error)
      ? error
      : state === 2
        ? (skippedCodes.get(entry?.skip ?? 0) ?? "ENTRY_SKIPPED")
        : "TRANSFER_FAILED";
    // Replayed failed journal entries can carry only the generic outcome.
    if (code === "TRANSFER_FAILED" && error === "TRANSFER_FAILED")
      code = this.previousCodes.get(entryPath) ?? code;
    this.details = [...this.details, { code, message: messages.get(code)!, entryPath }];
    return true;
  }

  snapshot(): ReadonlyArray<TransferWarning> {
    return this.omitted
      ? [
          ...this.details,
          {
            code: "ADDITIONAL_ENTRY_WARNINGS",
            message: `${this.omitted} additional entries had warnings.`,
          },
        ]
      : this.details;
  }
}
