/**
 * E4d: a large preview's text arrives in parts (`projects.readFilePreviewPart`) instead of one
 * JSON reply, so no single WebSocket message or JSON parse carries hundreds of megabytes. Parts
 * are taken in order; a failed part is asked again (the server keeps the part it last served),
 * and a read that stops early tells the server to drop the text at once.
 *
 * @module usePreviewLoad.parts
 */
import type { NativeApi } from "@bigbud/contracts/server/ipc.nativeApi.ts";
import {
  PROJECT_PREVIEW_TEXT_MAX_CHARS,
  type ProjectPreviewTextParts,
} from "@bigbud/contracts/workspace/projectReadPreview.ts";

const PART_ATTEMPTS = 3;
const pause = (attempt: number) => new Promise((resolve) => setTimeout(resolve, 200 * attempt));

export const PREVIEW_TEXT_TOO_LONG =
  "This file's text is too long for the app to hold in memory, so it can't be opened whole.";

/** The whole text of `parts`; `onProgress` reports characters received so far. */
export async function readPreviewTextParts(
  api: Pick<NativeApi, "projects">,
  parts: ProjectPreviewTextParts,
  signal: AbortSignal,
  onProgress?: (doneChars: number, totalChars: number) => void,
): Promise<string> {
  // Joining past the engine's string limit crashes the page rather than throwing.
  if (parts.chars > PROJECT_PREVIEW_TEXT_MAX_CHARS) {
    void api.projects
      .readFilePreviewPart({ handle: parts.handle, index: 0, release: true })
      .catch(() => undefined);
    throw new Error(PREVIEW_TEXT_TOO_LONG);
  }
  const pieces: string[] = [];
  let done = 0;
  try {
    for (let index = 0; index < parts.count; index += 1) {
      for (let attempt = 1; ; attempt += 1) {
        signal.throwIfAborted();
        try {
          const { text } = await api.projects.readFilePreviewPart(
            { handle: parts.handle, index },
            { signal },
          );
          pieces.push(text);
          done += text.length;
          break;
        } catch (cause) {
          if (signal.aborted || attempt >= PART_ATTEMPTS) throw cause;
          await pause(attempt);
        }
      }
      onProgress?.(done, parts.chars);
    }
  } catch (cause) {
    void api.projects
      .readFilePreviewPart({ handle: parts.handle, index: 0, release: true })
      .catch(() => undefined);
    throw cause;
  }
  if (done !== parts.chars) throw new Error("The file's text arrived incomplete. Reload the file.");
  try {
    return pieces.join("");
  } catch (cause) {
    if (cause instanceof RangeError) throw new Error(PREVIEW_TEXT_TOO_LONG, { cause });
    throw cause;
  }
}
