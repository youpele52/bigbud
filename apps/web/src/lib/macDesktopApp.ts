/**
 * Whether this is the bigbud app running on macOS. The desktop exposes this bridge only there, so
 * a browser on a Mac (possibly showing a bigbud on another computer) never matches.
 */
export function isMacDesktopApp(): boolean {
  return typeof globalThis.window?.desktopBridge?.getSystemPermissions === "function";
}
