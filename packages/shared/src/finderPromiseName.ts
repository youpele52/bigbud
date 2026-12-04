const utf8 = new TextEncoder();

/**
 * Whether `value` can be the name of an item dragged to Finder as a file promise: one path
 * segment that macOS can store (at most 255 bytes; no `/`, `:`, `\` or control character).
 * A Linux remote allows names this refuses. The web app checks it before it starts the native
 * drag, and the desktop app checks it again before it accepts one.
 */
export function isFinderPromiseName(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value !== "." &&
    value !== ".." &&
    value.length > 0 &&
    utf8.encode(value).length <= 255 &&
    !/[/:\\\p{Cc}]/u.test(value)
  );
}
