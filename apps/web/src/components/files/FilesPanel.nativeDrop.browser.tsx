import "../../index.css";

import type { ProjectEntry } from "@bigbud/contracts";
import * as Schema from "effect/Schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

const mocks = vi.hoisted(() => ({ start: vi.fn() }));
vi.mock("../transfers/transferStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../transfers/transferStore")>()),
  startTransfer: mocks.start,
}));

import { TransferStartInput } from "@bigbud/contracts/transfer/transfer.rpc.ts";
import { TransferGrant } from "@bigbud/contracts/transfer/transfer.schema.ts";
import { toastManager } from "../ui/toast";
import { renderFilesPanelTreeBody } from "./FilesPanel.body";

const targetId = "ssh:dev";
let bridgeDescriptor: PropertyDescriptor | undefined;
const grant = {
  operation: "upload",
  direction: "upload",
  canonicalLocalPath: "/Users/test/Desktop/file.txt",
  targetId,
  expiryUnixMs: 1800000000000,
  nonce128: "a".repeat(32),
  mac: "b".repeat(64),
};

function setBridge(transferGrantDroppedSources: () => Promise<unknown>) {
  Object.defineProperty(window, "desktopBridge", {
    configurable: true,
    value: { transferGrantDroppedSources },
  });
}

function renderBody(
  entries: ReadonlyArray<ProjectEntry>,
  nested: ReadonlyArray<ProjectEntry> = [],
  showLoading = false,
  onNativeUploadStarted?: (target: {
    readonly transferId: string;
    readonly executionTargetId: string;
    readonly workspaceRoot: string;
    readonly relativePath: string;
  }) => void,
) {
  return render(
    <div className="h-48 overflow-y-auto">
      {renderFilesPanelTreeBody({
        remote: true,
        executionTargetId: targetId,
        showLoading,
        error: null,
        entries,
        workspaceRoot: "/srv/project",
        previewPath: null,
        resolvedTheme: "dark",
        expandedDirectories: { docs: true },
        directoryStateByPath: { docs: { entries: nested, loading: false, error: null } },
        onNativeUploadStarted,
        onToggleDirectory: vi.fn(),
        onOpenFile: vi.fn(),
        onOpenContextMenu: vi.fn(),
      })}
    </div>,
  );
}

function dispatchNativeDrop(target: Element) {
  const dataTransfer = new DataTransfer();
  dataTransfer.items.add(new File(["contents"], "file.txt", { type: "text/plain" }));
  target.dispatchEvent(
    new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer }),
  );
  target.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }));
}

async function expectUpload(relativePath: string) {
  await vi.waitFor(() => expect(mocks.start).toHaveBeenCalledOnce());
  const input = mocks.start.mock.calls[0]?.[0];
  expect(Schema.decodeUnknownSync(TransferStartInput)(input)).toMatchObject({
    sources: [{ kind: "local", path: grant.canonicalLocalPath }],
    destination: {
      kind: "workspace",
      executionTargetId: targetId,
      workspaceRoot: "/srv/project",
      relativePath,
    },
    placement: "tree",
    sourceGrants: [Schema.decodeUnknownSync(TransferGrant)(grant)],
  });
}

beforeEach(() => {
  bridgeDescriptor = Object.getOwnPropertyDescriptor(window, "desktopBridge");
});
afterEach(() => {
  vi.unstubAllGlobals();
  if (bridgeDescriptor) Object.defineProperty(window, "desktopBridge", bridgeDescriptor);
  else Reflect.deleteProperty(window, "desktopBridge");
  mocks.start.mockReset();
});

describe("remote Files panel native upload drops", () => {
  it("uploads a native drop into an empty root using the schema-valid root path", async () => {
    mocks.start.mockImplementation((input) => {
      Schema.decodeUnknownSync(TransferStartInput)(input);
      return Promise.resolve("c".repeat(32));
    });
    setBridge(async () => [grant]);
    const onNativeUploadStarted = vi.fn();
    await renderBody([], [], true, onNativeUploadStarted);

    dispatchNativeDrop(document.querySelector(".min-h-full")!);
    await expectUpload(".");
    await vi.waitFor(() =>
      expect(onNativeUploadStarted).toHaveBeenCalledWith({
        transferId: "c".repeat(32),
        executionTargetId: targetId,
        workspaceRoot: "/srv/project",
        relativePath: ".",
      }),
    );
  });

  it("uploads onto a nested directory row into that directory", async () => {
    mocks.start.mockImplementation((input) => {
      Schema.decodeUnknownSync(TransferStartInput)(input);
      return Promise.resolve("c".repeat(32));
    });
    setBridge(async () => [grant]);
    const onNativeUploadStarted = vi.fn();
    await renderBody([{ path: "docs", kind: "directory" }], [], false, onNativeUploadStarted);

    dispatchNativeDrop(page.getByRole("button", { name: "docs" }).element());
    await expectUpload("docs");
    await vi.waitFor(() =>
      expect(onNativeUploadStarted).toHaveBeenCalledWith({
        transferId: "c".repeat(32),
        executionTargetId: targetId,
        workspaceRoot: "/srv/project",
        relativePath: "docs",
      }),
    );
  });

  it("uploads onto a file row into its parent directory", async () => {
    mocks.start.mockImplementation((input) => {
      Schema.decodeUnknownSync(TransferStartInput)(input);
      return Promise.resolve("c".repeat(32));
    });
    setBridge(async () => [grant]);
    await renderBody(
      [{ path: "docs", kind: "directory" }],
      [{ path: "docs/readme.md", kind: "file" }],
    );

    dispatchNativeDrop(page.getByRole("button", { name: "readme.md" }).element());
    await expectUpload("docs");
  });

  it("uploads onto a root file row into the root directory", async () => {
    mocks.start.mockImplementation((input) => {
      Schema.decodeUnknownSync(TransferStartInput)(input);
      return Promise.resolve("c".repeat(32));
    });
    setBridge(async () => [grant]);
    await renderBody([{ path: "file.md", kind: "file" }]);

    dispatchNativeDrop(page.getByRole("button", { name: "file.md" }).element());
    await expectUpload(".");
  });

  it("uploads a native drop on the blank root tree background", async () => {
    mocks.start.mockImplementation((input) => {
      Schema.decodeUnknownSync(TransferStartInput)(input);
      return Promise.resolve("c".repeat(32));
    });
    setBridge(async () => [grant]);
    await renderBody([{ path: "file.md", kind: "file" }]);

    dispatchNativeDrop(document.querySelector(".min-h-full")!);
    await expectUpload(".");
  });

  it("explains when the desktop bridge cannot authorize a native drop", async () => {
    const add = vi.spyOn(toastManager, "add").mockReturnValue("upload-error");
    setBridge(async () => null);
    await renderBody([]);

    dispatchNativeDrop(document.querySelector(".min-h-full")!);
    await vi.waitFor(() =>
      expect(add).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "error",
          title: "Unable to access dropped files",
        }),
      ),
    );
    expect(mocks.start).not.toHaveBeenCalled();
    add.mockRestore();
  });
});
