/**
 * E4c review finding 1: a patch save's inserted bytes above 1 MiB reach the server in parts
 * (`projects.writeFileUpload`, 4 MiB each) before the save, so no WebSocket message carries a
 * whole insert. The server answers how much it holds after every part; a part that failed is
 * sent again from there (after a short pause, so a reconnect can finish), and an upload the
 * server lost starts over. A failed upload is dropped on the server, best effort.
 *
 * @module fileEditDrafts.upload
 */
import type { NativeApi } from "@bigbud/contracts/server/ipc.nativeApi.ts";
import { PROJECT_WRITE_UPLOAD_PART_BYTES } from "@bigbud/contracts/workspace/projectWritePatch.ts";
import { bytesToBase64 } from "@bigbud/shared/filePatch";

const MAX_FAILURES = 6;
const MAX_RESTARTS = 2;
const pause = (attempt: number) =>
  new Promise((resolve) => setTimeout(resolve, Math.min(250 * 2 ** attempt, 4_000)));

/** A refusal (such as `serverBusy`) won't change by retrying at once. */
function refused(cause: unknown): boolean {
  return typeof cause === "object" && cause !== null && "refusal" in cause;
}

/** Drops the operation's upload on the server (best effort; the server also drops it itself). */
export function abortPatchUpload(
  api: Pick<NativeApi, "projects">,
  operationId: string,
  totalBytes: number,
): void {
  void api.projects
    .writeFileUpload({ operationId, totalBytes, offset: 0, data: "", abort: true })
    .catch(() => undefined);
}

export async function uploadPatchInserted(
  api: Pick<NativeApi, "projects">,
  operationId: string,
  inserted: Uint8Array,
  onProgress: (sent: number, total: number) => void,
  partBytes = PROJECT_WRITE_UPLOAD_PART_BYTES,
  executionTargetId?: string,
): Promise<void> {
  const totalBytes = inserted.byteLength;
  let offset = 0;
  let failures = 0;
  let restarts = 0;
  try {
    while (offset < totalBytes) {
      onProgress(offset, totalBytes);
      let received: number;
      try {
        ({ received } = await api.projects.writeFileUpload({
          operationId,
          ...(executionTargetId ? { executionTargetId } : {}),
          totalBytes,
          offset,
          data: bytesToBase64(inserted.subarray(offset, offset + partBytes)),
        }));
      } catch (cause) {
        if (refused(cause) || failures >= MAX_FAILURES) throw cause;
        await pause(failures);
        failures += 1;
        continue;
      }
      if (received <= offset) {
        // No progress: the server lost the upload (a restart or an idle timeout) and starts
        // over, or it holds less than was sent. Bounded either way.
        if (received === 0 && offset > 0 ? restarts++ >= MAX_RESTARTS : failures++ >= MAX_FAILURES)
          throw new Error("The save's bytes didn't reach bigbud.");
      }
      offset = Math.min(received, totalBytes);
    }
    onProgress(totalBytes, totalBytes);
  } catch (cause) {
    abortPatchUpload(api, operationId, totalBytes);
    throw cause;
  }
}
