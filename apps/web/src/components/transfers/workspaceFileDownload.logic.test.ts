import { describe, expect, it } from "vitest";

import {
  buildWorkspaceFileDownloadRequest,
  filenameFromContentDisposition,
} from "./workspaceFileDownload.logic";

const endpoint = {
  executionTargetId: "remote-a",
  workspaceRoot: "/workspace/My Project",
  relativePath: "docs/report #1.pdf",
};

describe("workspace file download route", () => {
  it("preserves safe workspace parameters and uses the local websocket token", () => {
    const request = buildWorkspaceFileDownloadRequest({
      httpOrigin: "http://127.0.0.1:3020",
      websocketUrl: "ws://127.0.0.1:3020/ws?token=local-secret",
      requestHeaders: {},
      ...endpoint,
    });
    const url = new URL(request.url);
    expect(url.pathname).toBe("/api/workspace-file-download");
    expect(url.searchParams.get("executionTargetId")).toBe(endpoint.executionTargetId);
    expect(url.searchParams.get("workspaceRoot")).toBe(endpoint.workspaceRoot);
    expect(url.searchParams.get("relativePath")).toBe(endpoint.relativePath);
    expect(url.searchParams.get("token")).toBe("local-secret");
    expect(request.headers).toEqual({});
  });

  it("uses remote-client bearer and revision headers without putting credentials in the URL", () => {
    const request = buildWorkspaceFileDownloadRequest({
      httpOrigin: "https://remote.example",
      websocketUrl: "wss://remote.example/ws?token=remote-secret",
      requestHeaders: {},
      ...endpoint,
    });
    const url = new URL(request.url);
    expect(request.headers.Authorization).toBe("Bearer remote-secret");
    expect(request.headers["x-bigbud-client-rpc-revision"]).toBe("1");
    expect(url.searchParams.has("token")).toBe(false);
  });

  it("leaves mobile gateway admission to the isolated gateway registration", () => {
    const request = buildWorkspaceFileDownloadRequest({
      httpOrigin: "https://gateway.ts.net",
      websocketUrl: "wss://gateway.ts.net/mobile-ws?token=mobile-session",
      requestHeaders: {},
      ...endpoint,
    });
    expect(request.headers).toEqual({});
    expect(new URL(request.url).searchParams.has("token")).toBe(false);
  });

  it("preserves bound-backend headers and does not add a renderer token", () => {
    const request = buildWorkspaceFileDownloadRequest({
      httpOrigin: "https://lease.example",
      websocketUrl: "ws://127.0.0.1:3020/ws?token=local-token",
      requestHeaders: {
        authorization: "Bearer lease-token",
        "x-bigbud-client-rpc-revision": "1",
      },
      ...endpoint,
    });
    expect(request.headers.authorization).toBe("Bearer lease-token");
    expect(new URL(request.url).searchParams.has("token")).toBe(false);
  });

  it("rejects ambiguous repeated websocket tokens", () => {
    expect(() =>
      buildWorkspaceFileDownloadRequest({
        httpOrigin: "http://localhost:3020",
        websocketUrl: "ws://localhost:3020/ws?token=one&token=two",
        requestHeaders: {},
        ...endpoint,
      }),
    ).toThrow(/repeated authentication tokens/);
  });

  it("extracts and sanitizes the server Content-Disposition filename", () => {
    expect(filenameFromContentDisposition("attachment; filename*=UTF-8''report%20%C3%A9.pdf")).toBe(
      "report é.pdf",
    );
    expect(filenameFromContentDisposition('attachment; filename="bad\\name.pdf"')).toBe(
      "bad_name.pdf",
    );
    expect(filenameFromContentDisposition(null)).toBeNull();
  });
});
