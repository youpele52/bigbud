import {
  REMOTE_BACKEND_CLIENT_RPC_REVISION,
  REMOTE_BACKEND_CLIENT_RPC_REVISION_HEADER,
} from "@bigbud/contracts/server/remoteBackendClientHandshake.ts";
import type {
  BrowserUploadBeginInput,
  BrowserUploadBeginResult,
  TransferUploadPartInput,
  TransferUploadPartResult,
} from "@bigbud/contracts/transfer/transfer.rpc.ts";
import type { TransferId } from "@bigbud/contracts/transfer/transfer.schema.ts";

import { resolveWsHttpOrigin, resolveWsHttpRequestHeaders } from "../../rpc/wsHttpOrigin";

export const BROWSER_UPLOAD_BEGIN_HTTP_PATH = "/api/transfers/browser-upload/begin";
export const BROWSER_UPLOAD_PART_HTTP_PATH = "/api/transfers/browser-upload/part";

function isLoopbackHostname(hostname: string) {
  return ["localhost", "127.0.0.1", "::1", "[::1]"].includes(hostname.toLowerCase());
}

export function buildBrowserUploadHttpRoutes(input: {
  readonly httpOrigin: string;
  readonly websocketUrl: string | null;
  readonly requestHeaders: Readonly<Record<string, string>>;
}) {
  const origin = new URL(input.httpOrigin);
  const websocketUrl = input.websocketUrl ? new URL(input.websocketUrl) : null;
  const headers = { ...input.requestHeaders };
  const hasAuthorization = Object.keys(headers).some(
    (name) => name.toLowerCase() === "authorization",
  );
  const mobileGateway =
    websocketUrl?.pathname.includes("/mobile-ws") ??
    (!websocketUrl && origin.hostname.toLowerCase().endsWith(".ts.net"));
  const tokens = websocketUrl?.searchParams.getAll("token") ?? [];
  if (tokens.length > 1) throw new Error("The web connection has repeated authentication tokens.");
  if (websocketUrl && isLoopbackHostname(websocketUrl.hostname) && !mobileGateway) {
    throw new Error("Local loopback browser uploads must use the WebSocket upload route.");
  }
  if (!hasAuthorization && tokens[0] && !mobileGateway) {
    headers.Authorization = `Bearer ${tokens[0]}`;
    headers[REMOTE_BACKEND_CLIENT_RPC_REVISION_HEADER] = String(REMOTE_BACKEND_CLIENT_RPC_REVISION);
  }
  if (
    !mobileGateway &&
    !Object.keys(headers).some((name) => name.toLowerCase() === "authorization")
  ) {
    throw new Error("No authenticated remote upload route is available; use the desktop app.");
  }
  return {
    beginUrl: new URL(BROWSER_UPLOAD_BEGIN_HTTP_PATH, origin).toString(),
    partUrl: new URL(BROWSER_UPLOAD_PART_HTTP_PATH, origin).toString(),
    headers,
  };
}

export class BrowserUploadHttpError extends Error {
  constructor(readonly status: number) {
    super(`Browser upload request failed (${status}).`);
  }
}

async function postJson<T>(input: {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly payload: unknown;
  readonly signal?: AbortSignal;
}): Promise<T> {
  const response = await fetch(input.url, {
    method: "POST",
    cache: "no-store",
    headers: { ...input.headers, "content-type": "application/json" },
    body: JSON.stringify(input.payload),
    ...(input.signal ? { signal: input.signal } : {}),
  });
  if (!response.ok) throw new BrowserUploadHttpError(response.status);
  return (await response.json()) as T;
}

export function createBrowserUploadHttpTransport(input?: {
  readonly httpOrigin?: string;
  readonly websocketUrl?: string | null;
  readonly requestHeaders?: Readonly<Record<string, string>>;
}) {
  const websocketUrl =
    input?.websocketUrl ??
    (typeof window !== "undefined"
      ? (window.desktopBridge?.getWsUrl?.() ??
        (import.meta.env.VITE_WS_URL as string | undefined) ??
        null)
      : null);
  const routes = buildBrowserUploadHttpRoutes({
    httpOrigin: input?.httpOrigin ?? resolveWsHttpOrigin(),
    websocketUrl,
    requestHeaders: input?.requestHeaders ?? resolveWsHttpRequestHeaders(),
  });
  return {
    begin: async (payload: BrowserUploadBeginInput): Promise<BrowserUploadBeginResult> => {
      const result = await postJson<{
        readonly transferId: TransferId;
        readonly nextOffset?: number;
        readonly handedOff?: boolean;
      }>({
        url: routes.beginUrl,
        headers: routes.headers,
        payload,
      });
      if (!result || typeof result.transferId !== "string") {
        throw new Error("The browser upload service returned an invalid transfer ID.");
      }
      return typeof result.handedOff === "boolean" && typeof result.nextOffset === "number"
        ? {
            transferId: result.transferId,
            nextOffset: result.nextOffset,
            handedOff: result.handedOff,
          }
        : result.transferId;
    },
    uploadPart: (payload: TransferUploadPartInput, signal?: AbortSignal) =>
      postJson<TransferUploadPartResult>({
        url: routes.partUrl,
        headers: routes.headers,
        payload,
        ...(signal ? { signal } : {}),
      }),
  };
}
