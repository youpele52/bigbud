import { resolveWsHttpOrigin, resolveWsHttpRequestHeaders } from "../../rpc/wsHttpOrigin";
import { toastManager } from "../ui/toast";
import {
  buildWorkspaceFileDownloadRequest,
  filenameFromContentDisposition,
  sanitizeDownloadFilename,
} from "./workspaceFileDownload.logic";

function suggestedFilename(relativePath: string) {
  const name = relativePath.split(/[\\/]/).at(-1) || "download";
  return sanitizeDownloadFilename(name) ?? "download";
}

function triggerBrowserDownload(url: string) {
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.rel = "noreferrer";
  anchor.style.display = "none";
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
}

async function streamAuthenticatedDownload(
  url: string,
  headers: Readonly<Record<string, string>>,
  relativePath: string,
) {
  const picker = (
    window as Window & {
      showSaveFilePicker?: (options: {
        suggestedName: string;
      }) => Promise<{ createWritable: () => Promise<WritableStream<Uint8Array>> }>;
    }
  ).showSaveFilePicker;
  if (!picker) {
    toastManager.add({
      type: "warning",
      title: "This browser cannot save the remote download safely",
      description: "Use the desktop app or a browser that supports streaming file saves.",
    });
    return;
  }

  const destination = await picker({ suggestedName: suggestedFilename(relativePath) });
  const response = await fetch(url, { method: "GET", cache: "no-store", headers });
  if (!response.ok) throw new Error(`Download failed (${response.status}).`);
  if (!filenameFromContentDisposition(response.headers.get("content-disposition"))) {
    throw new Error("The server did not provide a safe download filename.");
  }
  if (!response.body) throw new Error("The server did not provide a streaming response.");
  await response.body.pipeTo(await destination.createWritable());
}

export async function downloadWorkspaceFile(input: {
  readonly executionTargetId: string;
  readonly workspaceRoot: string;
  readonly relativePath: string;
}) {
  try {
    const websocketUrl =
      window.desktopBridge?.getWsUrl?.() ??
      (import.meta.env.VITE_WS_URL as string | undefined) ??
      null;
    const request = buildWorkspaceFileDownloadRequest({
      httpOrigin: resolveWsHttpOrigin(),
      websocketUrl,
      requestHeaders: resolveWsHttpRequestHeaders(),
      executionTargetId: input.executionTargetId,
      workspaceRoot: input.workspaceRoot,
      relativePath: input.relativePath,
    });
    if (Object.keys(request.headers).length === 0) {
      triggerBrowserDownload(request.url);
      return;
    }
    await streamAuthenticatedDownload(request.url, request.headers, input.relativePath);
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") return;
    toastManager.add({
      type: "error",
      title: "Unable to download workspace file",
      description: error instanceof Error ? error.message : "The download could not be started.",
    });
  }
}
