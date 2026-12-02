import { describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

const mocks = vi.hoisted(() => ({
  downloadRemoteEntry: vi.fn(),
}));
vi.mock("./fileTransferActions", () => ({ downloadRemoteEntry: mocks.downloadRemoteEntry }));

import { FileOpenTargetContext } from "../files/fileOpenTarget.context";
import { FileTargetContextMenu } from "../files/FileTargetContextMenu";
import { downloadWorkspaceFile } from "./workspaceFileDownload";

describe("web workspace file download", () => {
  it("streams a browser file action through the Content-Disposition route URL", async () => {
    const clickedUrls: string[] = [];
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(function (this: HTMLAnchorElement) {
        clickedUrls.push(this.href);
      });
    const oldBridge = window.desktopBridge;
    Reflect.deleteProperty(window, "desktopBridge");
    await downloadWorkspaceFile({
      executionTargetId: "remote-a",
      workspaceRoot: "/workspace/My Project",
      relativePath: "docs/report #1.pdf",
    });
    expect(clickedUrls).toHaveLength(1);
    const requestUrl = new URL(clickedUrls[0]!);
    expect(requestUrl.pathname).toBe("/api/workspace-file-download");
    expect(requestUrl.searchParams.get("relativePath")).toBe("docs/report #1.pdf");
    click.mockRestore();
    if (oldBridge) window.desktopBridge = oldBridge;
    else Reflect.deleteProperty(window, "desktopBridge");
  });

  it("streams authenticated remote bytes to a file handle without buffering the response", async () => {
    const bridgeDescriptor = Object.getOwnPropertyDescriptor(window, "desktopBridge");
    const pickerDescriptor = Object.getOwnPropertyDescriptor(window, "showSaveFilePicker");
    Object.defineProperty(window, "desktopBridge", {
      configurable: true,
      value: { getWsUrl: () => "wss://remote.example/ws?token=remote-secret" },
    });
    const written: Uint8Array[] = [];
    Object.defineProperty(window, "showSaveFilePicker", {
      configurable: true,
      value: vi.fn(async () => ({
        createWritable: async () =>
          new WritableStream<Uint8Array>({
            write: (chunk) => {
              written.push(chunk);
            },
          }),
      })),
    });
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode("streamed-bytes"));
              controller.close();
            },
          }),
          {
            headers: { "content-disposition": "attachment; filename=report.pdf" },
          },
        ),
    );
    vi.stubGlobal("fetch", fetchMock);
    try {
      await downloadWorkspaceFile({
        executionTargetId: "remote-a",
        workspaceRoot: "/workspace/project",
        relativePath: "docs/report.pdf",
      });
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(fetchMock.mock.calls[0]![1]?.headers).toMatchObject({
        Authorization: "Bearer remote-secret",
        "x-bigbud-client-rpc-revision": "1",
      });
      expect(written.map((chunk) => new TextDecoder().decode(chunk)).join("")).toBe(
        "streamed-bytes",
      );
    } finally {
      vi.unstubAllGlobals();
      if (bridgeDescriptor) Object.defineProperty(window, "desktopBridge", bridgeDescriptor);
      else Reflect.deleteProperty(window, "desktopBridge");
      if (pickerDescriptor) Object.defineProperty(window, "showSaveFilePicker", pickerDescriptor);
      else Reflect.deleteProperty(window, "showSaveFilePicker");
    }
  });

  it("offers browser single-file Download but disables folder Download with Q6 copy", async () => {
    const context = (kind: "file" | "directory") => (
      <FileOpenTargetContext.Provider value={"remote-a" as never}>
        <FileTargetContextMenu
          targetPath={`/workspace/${kind === "file" ? "file.txt" : "folder"}`}
          workspaceRoot="/workspace"
          kind={kind}
          position={{ x: 10, y: 10 }}
          onClose={vi.fn()}
        />
      </FileOpenTargetContext.Provider>
    );
    const previousBridge = window.desktopBridge;
    Reflect.deleteProperty(window, "desktopBridge");
    await render(context("file"));
    const fileDownload = page.getByRole("menuitem", { name: "Download" });
    await expect.element(fileDownload).toBeEnabled();
    await userEvent.click(fileDownload);
    expect(mocks.downloadRemoteEntry).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "file", saveAs: false }),
    );

    await render(context("directory"));
    const folderDownload = page.getByRole("menuitem", { name: "Download" });
    await expect.element(folderDownload).toBeDisabled();
    expect(folderDownload.element().getAttribute("title")).toBe(
      "Folder downloads need the desktop app",
    );
    if (previousBridge) window.desktopBridge = previousBridge;
  });
});
