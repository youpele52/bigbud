import { afterEach, describe, expect, it, vi } from "vitest";

import {
  BROWSER_UPLOAD_BEGIN_HTTP_PATH,
  BROWSER_UPLOAD_PART_HTTP_PATH,
  buildBrowserUploadHttpRoutes,
  createBrowserUploadHttpTransport,
} from "./browserUpload.http";

const input = {
  httpOrigin: "https://remote.example",
  requestHeaders: {},
};

describe("browser upload HTTP transport routes", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("uses remote-client bearer and revision auth for direct remote uploads", () => {
    const routes = buildBrowserUploadHttpRoutes({
      ...input,
      websocketUrl: "wss://remote.example/ws?token=client-secret",
    });
    expect(routes.beginUrl).toBe(`https://remote.example${BROWSER_UPLOAD_BEGIN_HTTP_PATH}`);
    expect(routes.partUrl).toBe(`https://remote.example${BROWSER_UPLOAD_PART_HTTP_PATH}`);
    expect(routes.headers).toEqual({
      Authorization: "Bearer client-secret",
      "x-bigbud-client-rpc-revision": "1",
    });
    expect(routes.beginUrl).not.toContain("client-secret");
  });

  it("leaves mobile-gateway admission to the gateway and never forwards its session token", () => {
    const routes = buildBrowserUploadHttpRoutes({
      httpOrigin: "https://gateway.ts.net",
      requestHeaders: {},
      websocketUrl: "wss://gateway.ts.net/mobile-ws?token=mobile-session",
    });
    expect(routes.headers).toEqual({});
    expect(routes.beginUrl).not.toContain("mobile-session");
    expect(routes.partUrl).toBe(`https://gateway.ts.net${BROWSER_UPLOAD_PART_HTTP_PATH}`);
  });

  it("posts the typed begin and part payloads to the registered HTTP paths", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        const serializedUrl = String(url);
        calls.push({ url: serializedUrl, init: init ?? {} });
        return serializedUrl.endsWith(BROWSER_UPLOAD_BEGIN_HTTP_PATH)
          ? new Response(JSON.stringify({ transferId: "0123456789abcdef0123456789abcdef" }), {
              status: 200,
              headers: { "content-type": "application/json" },
            })
          : new Response(
              JSON.stringify({
                transferId: "0123456789abcdef0123456789abcdef",
                nextOffset: 3,
                complete: true,
                aborted: false,
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
      }),
    );
    const transport = createBrowserUploadHttpTransport({
      httpOrigin: "https://remote.example",
      websocketUrl: "wss://remote.example/ws?token=client-secret",
      requestHeaders: {},
    });
    const begin = {
      filename: "report.txt",
      size: 3,
      destination: {
        executionTargetId: "remote-a",
        workspaceRoot: "/workspace/project",
        relativePath: "docs",
      },
      placement: "tree" as const,
    };
    const transferId = await transport.begin(begin);
    if (typeof transferId !== "string") throw new Error("Expected a legacy upload ID");
    const part = await transport.uploadPart({
      transferId,
      entryIndex: 0,
      offset: 0,
      data: "YWJj",
    });
    expect(transferId).toBe("0123456789abcdef0123456789abcdef");
    expect(part.complete).toBe(true);
    expect(calls.map((call) => call.url)).toEqual([
      `https://remote.example${BROWSER_UPLOAD_BEGIN_HTTP_PATH}`,
      `https://remote.example${BROWSER_UPLOAD_PART_HTTP_PATH}`,
    ]);
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual(begin);
    expect(String(calls[0]!.init.body)).not.toContain("canonicalLocalPath");
    expect((calls[1]!.init.headers as Record<string, string>).Authorization).toBe(
      "Bearer client-secret",
    );
  });

  it("refuses local WebSocket URLs and missing remote credentials", () => {
    expect(() =>
      buildBrowserUploadHttpRoutes({
        httpOrigin: "http://127.0.0.1:3020",
        requestHeaders: {},
        websocketUrl: "ws://127.0.0.1:3020/ws?token=local-session",
      }),
    ).toThrow(/must use the WebSocket upload route/);
    expect(() =>
      buildBrowserUploadHttpRoutes({
        ...input,
        websocketUrl: "wss://remote.example/ws",
      }),
    ).toThrow(/No authenticated remote upload route/);
  });
});
