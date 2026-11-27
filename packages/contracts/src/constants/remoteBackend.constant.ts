/**
 * Remote backend client availability (decision 2026-11-27).
 *
 * A Windows desktop app does not set up, open or relay a remote backend; the server and desktop
 * shell refuse with this value-free message. Windows was never a remote backend host either.
 */
export const REMOTE_BACKEND_WINDOWS_CLIENT_UNAVAILABLE_MESSAGE =
  "The remote backend isn't available on Windows yet.";
