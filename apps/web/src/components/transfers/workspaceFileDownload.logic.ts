import {
  REMOTE_BACKEND_CLIENT_RPC_REVISION,
  REMOTE_BACKEND_CLIENT_RPC_REVISION_HEADER,
} from "@bigbud/contracts/server/remoteBackendClientHandshake.ts";

function isLoopbackHostname(hostname: string) {
  return ["localhost", "127.0.0.1", "::1", "[::1]"].includes(hostname.toLowerCase());
}

export interface WorkspaceFileDownloadRouteInput {
  readonly httpOrigin: string;
  readonly websocketUrl: string | null;
  readonly requestHeaders: Readonly<Record<string, string>>;
  readonly executionTargetId: string;
  readonly workspaceRoot: string;
  readonly relativePath: string;
}

export interface WorkspaceFileDownloadRequest {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
}

export function buildWorkspaceFileDownloadRequest(
  input: WorkspaceFileDownloadRouteInput,
): WorkspaceFileDownloadRequest {
  const url = new URL("/api/workspace-file-download", input.httpOrigin);
  url.searchParams.set("executionTargetId", input.executionTargetId);
  url.searchParams.set("workspaceRoot", input.workspaceRoot);
  url.searchParams.set("relativePath", input.relativePath);

  const headers = { ...input.requestHeaders };
  const hasAuthorization = Object.keys(headers).some(
    (name) => name.toLowerCase() === "authorization",
  );
  const websocketUrl = input.websocketUrl ? new URL(input.websocketUrl) : null;
  const mobileGateway = websocketUrl?.pathname.includes("/mobile-ws") ?? false;
  const tokens = websocketUrl?.searchParams.getAll("token") ?? [];
  if (tokens.length > 1) throw new Error("The web connection has repeated authentication tokens.");
  const token = tokens[0];

  if (!hasAuthorization && token && websocketUrl && !mobileGateway) {
    if (isLoopbackHostname(websocketUrl.hostname)) {
      url.searchParams.set("token", token);
    } else {
      headers.Authorization = `Bearer ${token}`;
      headers[REMOTE_BACKEND_CLIENT_RPC_REVISION_HEADER] = String(
        REMOTE_BACKEND_CLIENT_RPC_REVISION,
      );
    }
  } else if (
    !hasAuthorization &&
    !mobileGateway &&
    websocketUrl &&
    !isLoopbackHostname(websocketUrl.hostname)
  ) {
    throw new Error("No authenticated remote download route is available; use the desktop app.");
  }

  return { url: url.toString(), headers };
}

export function sanitizeDownloadFilename(value: string): string | null {
  let safe = "";
  for (const character of value) {
    const code = character.charCodeAt(0);
    safe +=
      character === "/" ||
      character === "\\" ||
      character === '"' ||
      code === 0 ||
      code === 10 ||
      code === 13
        ? "_"
        : character;
  }
  return safe || null;
}

export function filenameFromContentDisposition(value: string | null): string | null {
  if (!value) return null;
  const encoded = value.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  if (encoded) {
    try {
      const decoded = decodeURIComponent(encoded.replace(/^"|"$/g, ""));
      return sanitizeDownloadFilename(decoded);
    } catch {
      return null;
    }
  }
  const quoted = value.match(/filename="([^"]*)"/i)?.[1];
  const plain = quoted ?? value.match(/filename=([^;]+)/i)?.[1]?.trim();
  if (!plain) return null;
  return sanitizeDownloadFilename(plain);
}
