const LOOPBACK_HOSTNAMES = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

export function isLocalLoopbackWebMode(input: {
  readonly hostname: string;
  readonly websocketUrl?: string | null;
  readonly hasDesktopBridge: boolean;
  readonly hasNativeApi?: boolean;
}): boolean {
  if (
    input.hasDesktopBridge ||
    input.hasNativeApi ||
    !LOOPBACK_HOSTNAMES.has(input.hostname.toLowerCase())
  )
    return false;
  if (!input.websocketUrl) return true;
  try {
    const websocket = new URL(input.websocketUrl);
    return (
      LOOPBACK_HOSTNAMES.has(websocket.hostname.toLowerCase()) &&
      !websocket.pathname.includes("/mobile-ws")
    );
  } catch {
    return false;
  }
}
