import {
  TRANSFER_BROWSER_UPLOAD_MAX_BYTES,
  TRANSFER_UPLOAD_PART_BYTES,
} from "@bigbud/contracts/transfer/transfer.limits.ts";
import type {
  BrowserUploadBeginInput,
  BrowserUploadBeginResult,
  TransferUploadPartInput,
  TransferUploadPartResult,
} from "@bigbud/contracts/transfer/transfer.rpc.ts";
import type { TransferSnapshot } from "@bigbud/contracts/transfer/transfer.schema.ts";
import { bytesToBase64 } from "@bigbud/shared/filePatch";

import { getWsRpcClient } from "../../rpc/wsRpcClient";
import { toastManager } from "../ui/toast";
import { BrowserUploadHttpError, createBrowserUploadHttpTransport } from "./browserUpload.http";
import { browserUploadCheckpoint } from "./browserUpload.checkpoint";
import { resolveWsHttpOrigin } from "../../rpc/wsHttpOrigin";
import { isLocalLoopbackWebMode } from "./browserUpload.logic";
import { registerBrowserUpload, unregisterBrowserUpload } from "./browserUpload.sessions";
import { upsertTransferSnapshot } from "./transferStore";

interface BrowserUploadTarget {
  readonly executionTargetId: string;
  readonly workspaceRoot: string;
  readonly relativePath: string;
}

interface BrowserUploadTransport {
  readonly begin: (payload: BrowserUploadBeginInput) => Promise<BrowserUploadBeginResult>;
  readonly uploadPart: (
    payload: TransferUploadPartInput,
    signal?: AbortSignal,
  ) => Promise<TransferUploadPartResult>;
}

function localSnapshot(input: {
  readonly transferId: string;
  readonly destination: BrowserUploadTarget;
  readonly filename: string;
  readonly size: number;
  readonly bytesDone: number;
  readonly state: TransferSnapshot["state"];
  readonly reason?: string;
}): TransferSnapshot {
  return {
    transferId: input.transferId,
    state: input.state,
    direction: "upload",
    executionTargetId: input.destination.executionTargetId,
    bytesDone: input.bytesDone,
    bytesTotal: input.size,
    activeFiles: [
      {
        index: 0,
        relativePath: input.filename,
        bytesDone: input.bytesDone,
        bytesTotal: input.size,
        savedByDelta: 0,
        state:
          input.state === "done"
            ? "done"
            : input.state === "failed" || input.state === "cancelled"
              ? "failed"
              : "transferring",
      },
    ],
    filesDone: input.state === "done" ? 1 : 0,
    filesTotal: 1,
    savedByDelta: 0,
    warnings: [],
    published: [],
    reason: input.reason ?? input.filename,
  };
}

function uploadError(error: unknown) {
  return error instanceof Error ? error.message : "The browser upload could not be completed.";
}

async function uploadBrowserFile(
  file: File,
  destination: BrowserUploadTarget,
  transport: BrowserUploadTransport,
) {
  if (file.size > TRANSFER_BROWSER_UPLOAD_MAX_BYTES) {
    toastManager.add({
      type: "error",
      title: `Unable to upload ${file.name}`,
      description: `Files must be no larger than ${Math.floor(TRANSFER_BROWSER_UPLOAD_MAX_BYTES / 1048576)} MiB in browser mode.`,
    });
    return;
  }
  const controller = new AbortController();
  let transferId: string | null = null;
  let offset = 0;
  let finalized = false;
  let checkpoint: Awaited<ReturnType<typeof browserUploadCheckpoint>>;
  try {
    const request: BrowserUploadBeginInput = {
      filename: file.name,
      size: file.size,
      destination: {
        executionTargetId: destination.executionTargetId,
        workspaceRoot: destination.workspaceRoot,
        relativePath: destination.relativePath || ".",
      },
      placement: "tree",
    };
    checkpoint = await browserUploadCheckpoint(file, request, resolveWsHttpOrigin());
    let receipt: BrowserUploadBeginResult;
    try {
      receipt = await transport.begin(
        checkpoint ? { ...request, resume: checkpoint.resume } : request,
      );
    } catch (error) {
      if (
        !checkpoint ||
        checkpoint.retry ||
        !(error instanceof BrowserUploadHttpError) ||
        error.status !== 400
      )
        throw error;
      checkpoint.forget();
      checkpoint = undefined;
      receipt = await transport.begin(request);
    }
    if (typeof receipt === "string") {
      transferId = receipt;
      checkpoint?.forget();
      checkpoint = undefined;
    } else {
      transferId = receipt.transferId;
      offset = receipt.nextOffset;
      if (
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        offset > file.size ||
        (receipt.handedOff
          ? offset !== file.size
          : offset === file.size || offset % TRANSFER_UPLOAD_PART_BYTES !== 0)
      )
        throw new Error("Invalid browser upload checkpoint.");
      if (receipt.handedOff) {
        checkpoint?.forget();
        return;
      }
    }
    registerBrowserUpload(transferId, controller);
    upsertTransferSnapshot(
      localSnapshot({
        transferId,
        destination,
        filename: file.name,
        size: file.size,
        bytesDone: offset,
        state: file.size === 0 ? "done" : "running",
      }),
    );
    if (file.size === 0) {
      finalized = true;
      return;
    }

    while (offset < file.size) {
      if (controller.signal.aborted) throw new DOMException("Upload cancelled", "AbortError");
      const end = Math.min(offset + TRANSFER_UPLOAD_PART_BYTES, file.size);
      const bytes = new Uint8Array(await file.slice(offset, end).arrayBuffer());
      const result = await transport.uploadPart(
        {
          transferId,
          ...(checkpoint ? { resumeKey: checkpoint.resume.key } : {}),
          entryIndex: 0,
          offset,
          data: bytesToBase64(bytes),
        },
        controller.signal,
      );
      if (result.transferId !== transferId)
        throw new Error("Browser upload session changed unexpectedly.");
      if (result.aborted) {
        controller.abort();
        throw new DOMException("Upload cancelled", "AbortError");
      }
      if (result.nextOffset <= offset || result.nextOffset > file.size) {
        throw new Error("The server acknowledged an invalid upload offset.");
      }
      offset = result.nextOffset;
      if (result.complete && offset !== file.size) {
        throw new Error("The server finalized the upload before all file bytes were acknowledged.");
      }
      finalized = result.complete;
      upsertTransferSnapshot(
        localSnapshot({
          transferId,
          destination,
          filename: file.name,
          size: file.size,
          bytesDone: offset,
          state: finalized ? "done" : "running",
        }),
      );
      if (finalized) {
        checkpoint?.forget();
        return;
      }
    }
    throw new Error("The server did not finalize the browser upload.");
  } catch (error) {
    const cancelled =
      controller.signal.aborted || (error instanceof DOMException && error.name === "AbortError");
    if (transferId && !finalized) {
      if (!controller.signal.aborted) controller.abort();
      if (cancelled || !checkpoint) {
        await transport
          .uploadPart({
            transferId,
            abort: true,
            ...(checkpoint ? { resumeKey: checkpoint.resume.key } : {}),
          })
          .catch(() => undefined);
        checkpoint?.forget();
      }
      upsertTransferSnapshot(
        localSnapshot({
          transferId,
          destination,
          filename: file.name,
          size: file.size,
          bytesDone: offset,
          state: cancelled ? "cancelled" : "failed",
          reason: cancelled
            ? "Upload cancelled"
            : checkpoint
              ? "Upload interrupted. Drop the same file here again to continue."
              : uploadError(error),
        }),
      );
    }
    if (!cancelled && !transferId) {
      toastManager.add({
        type: "error",
        title: `Unable to upload ${file.name}`,
        description: uploadError(error),
      });
    }
  } finally {
    if (transferId) unregisterBrowserUpload(transferId);
  }
}

export async function uploadBrowserFiles(input: {
  readonly files: ReadonlyArray<File>;
  readonly destination: BrowserUploadTarget;
}) {
  if (typeof window === "undefined" || window.desktopBridge) {
    toastManager.add({
      type: "warning",
      title: "Browser upload unavailable",
      description: "Desktop file drops must use the native transfer grant flow.",
    });
    return;
  }
  const websocketUrl = (import.meta.env.VITE_WS_URL as string | undefined) ?? null;
  const localLoopback = isLocalLoopbackWebMode({
    hostname: window.location.hostname,
    websocketUrl,
    hasDesktopBridge: false,
    hasNativeApi: Boolean(window.nativeApi),
  });
  let transport: BrowserUploadTransport;
  if (localLoopback) {
    const client = getWsRpcClient().transfers;
    transport = {
      begin: client.beginBrowserUpload,
      uploadPart: (payload, signal) =>
        signal ? client.uploadBrowserPart(payload, { signal }) : client.uploadBrowserPart(payload),
    };
  } else {
    try {
      transport = createBrowserUploadHttpTransport({ websocketUrl });
    } catch (error) {
      toastManager.add({
        type: "warning",
        title: "Browser uploads are unavailable here",
        description:
          error instanceof Error ? error.message : "No authenticated upload route is available.",
      });
      return;
    }
  }
  for (const file of input.files) await uploadBrowserFile(file, input.destination, transport);
}
