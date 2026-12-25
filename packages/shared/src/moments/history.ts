/**
 * Per-client moment history: the last-shown id used by the pick's "no
 * immediate repeat" rule. Moments cannot be dismissed; they end with their
 * window or the Moments setting. Storage is injected (`localStorage` on web,
 * keyed per server host on mobile web); unreadable or unwritable storage
 * degrades to an empty history.
 */

export const DEFAULT_MOMENT_HISTORY_KEY = "bigbud:moments:v1";

/** The subset of `Storage` the history needs. */
export interface MomentHistoryStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface MomentHistory {
  readonly lastShownId: () => string | undefined;
  readonly recordShown: (id: string) => void;
}

interface StoredHistory {
  readonly lastShownId?: string;
}

function read(storage: MomentHistoryStorage, key: string): StoredHistory {
  try {
    const raw = storage.getItem(key);
    if (raw === null) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return {};
    const lastShownId = (parsed as Record<string, unknown>).lastShownId;
    return typeof lastShownId === "string" ? { lastShownId } : {};
  } catch {
    return {};
  }
}

function write(storage: MomentHistoryStorage, key: string, history: StoredHistory): void {
  try {
    storage.setItem(key, JSON.stringify(history));
  } catch {
    // Quota or privacy-mode failures only cost the history, never the surface.
  }
}

export function createMomentHistory(
  storage: MomentHistoryStorage,
  key: string = DEFAULT_MOMENT_HISTORY_KEY,
): MomentHistory {
  return {
    lastShownId: () => read(storage, key).lastShownId,
    recordShown: (id) => write(storage, key, { lastShownId: id }),
  };
}
