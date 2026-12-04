/**
 * E4c: progress of a large patch save, polled from the server while it runs, shown on the
 * draft ("Saving… 12 / 50 MiB"). Small saves are not polled.
 *
 * @module fileEditDrafts.progress
 */
import { readNativeApi } from "../../rpc/nativeApi";
import { updateFileEditDraft as update, type DraftEntry } from "./fileEditDrafts.state";

const POLL_MS = 400;
/** Saves sending or writing at least this much show progress. */
export const PROGRESS_MIN_BYTES = 4 * 1024 * 1024;

/** Polls until the returned stop function is called; stopping clears the draft's progress. */
export function watchFileEditSaveProgress(entry: DraftEntry, operationId: string): () => void {
  const api = readNativeApi();
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const poll = async () => {
    if (stopped || !api) return;
    try {
      const progress = await api.projects.writeFileProgress({ operationId });
      if (!stopped && entry.writing && progress.phase !== "idle")
        update(entry, { ...entry.draft, progress: { ...progress, phase: progress.phase } });
    } catch {
      // Progress is a courtesy; the save's own result decides.
    }
    if (!stopped) timer = setTimeout(() => void poll(), POLL_MS);
  };
  timer = setTimeout(() => void poll(), POLL_MS);
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    clearFileEditSaveProgress(entry);
  };
}

/** Drops the draft's progress display, if any. */
export function clearFileEditSaveProgress(entry: DraftEntry): void {
  if (!entry.draft.progress) return;
  const { progress: _done, ...rest } = entry.draft;
  update(entry, rest);
}
