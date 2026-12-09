export const FILE_HISTORY_LIMIT = 5;
export const FILE_HISTORY_WORKSPACE_LIMIT = 50;
export const RECENT_FOLDER_LIMIT = 25;

export interface FileHistoryEntry {
  readonly path: string;
  readonly position: { readonly line: number; readonly column: number | null } | null;
  readonly scrollTop: number | null;
}

export interface FileHistory {
  readonly entries: ReadonlyArray<FileHistoryEntry>;
  readonly index: number;
  readonly recentPaths?: ReadonlyArray<string>;
}

const RECENT_FILE_LIMIT = 25;
export function recentFilePaths(history: FileHistory): readonly string[] {
  return (
    history.recentPaths ?? [...new Set(history.entries.map((entry) => entry.path).toReversed())]
  );
}

function recordVisit(history: FileHistory, path: string) {
  return [path, ...recentFilePaths(history).filter((item) => item !== path)].slice(
    0,
    RECENT_FILE_LIMIT,
  );
}

export const EMPTY_FILE_HISTORY: FileHistory = { entries: [], index: -1 };
export const emptyFileHistory = (): FileHistory => EMPTY_FILE_HISTORY;

export function openFileInHistory(history: FileHistory, entry: FileHistoryEntry): FileHistory {
  const current = history.entries[history.index];
  if (current?.path === entry.path) {
    const entries = history.entries.slice();
    entries[history.index] = entry;
    return { entries, index: history.index, recentPaths: recordVisit(history, entry.path) };
  }

  const nextEntries = [...history.entries.slice(0, history.index + 1), entry];
  const entries = nextEntries.slice(-FILE_HISTORY_LIMIT);
  return { entries, index: entries.length - 1, recentPaths: recordVisit(history, entry.path) };
}

export function removeFileFromHistory(history: FileHistory, path: string): FileHistory {
  const recentPaths = recentFilePaths(history).filter((item) => item !== path);
  const entries = history.entries.filter((entry) => entry.path !== path);
  if (!recentPaths.length && !entries.length) return emptyFileHistory();
  const removedBefore = history.entries
    .slice(0, history.index)
    .filter((entry) => entry.path === path).length;
  return {
    entries,
    index: Math.min(history.index - removedBefore, entries.length - 1),
    recentPaths,
  };
}

export function updateCurrentFileHistoryEntry(
  history: FileHistory,
  update: Partial<Pick<FileHistoryEntry, "position" | "scrollTop">>,
): FileHistory {
  const current = history.entries[history.index];
  if (!current) return history;
  const entries = history.entries.slice();
  entries[history.index] = { ...current, ...update };
  return { ...history, entries };
}

export function moveFileHistory(history: FileHistory, delta: number): FileHistory {
  const index = history.index + delta;
  const entry = history.entries[index];
  if (!entry) return history;
  return { ...history, index, recentPaths: recordVisit(history, entry.path) };
}

export function canMoveFileHistory(history: FileHistory, delta: -1 | 1): boolean {
  const index = history.index + delta;
  return index >= 0 && index < history.entries.length;
}

function normalizePosition(value: unknown): FileHistoryEntry["position"] {
  if (typeof value !== "object" || value === null) return null;
  const position = value as Record<string, unknown>;
  if (
    !Number.isFinite(position.line) ||
    (position.column !== null && !Number.isFinite(position.column))
  ) {
    return null;
  }
  return {
    line: Number(position.line),
    column: position.column === null ? null : Number(position.column),
  };
}

export function normalizeFileHistory(value: unknown): FileHistory {
  if (typeof value !== "object" || value === null) return emptyFileHistory();
  const candidate = value as { entries?: unknown; index?: unknown; recentPaths?: unknown };
  if (!Array.isArray(candidate.entries)) return emptyFileHistory();

  const entries = candidate.entries
    .flatMap((entry): FileHistoryEntry[] => {
      if (typeof entry !== "object" || entry === null) return [];
      const record = entry as Record<string, unknown>;
      if (typeof record.path !== "string" || record.path.length === 0) return [];
      return [
        {
          path: record.path,
          position: normalizePosition(record.position),
          scrollTop:
            Number.isFinite(record.scrollTop) && Number(record.scrollTop) >= 0
              ? Number(record.scrollTop)
              : null,
        },
      ];
    })
    .slice(-FILE_HISTORY_LIMIT);
  const recentPaths = Array.isArray(candidate.recentPaths)
    ? [
        ...new Set(
          candidate.recentPaths.filter((p): p is string => typeof p === "string" && p.length > 0),
        ),
      ].slice(0, RECENT_FILE_LIMIT)
    : [];
  if (!entries.length)
    return recentPaths.length ? { entries, index: -1, recentPaths } : emptyFileHistory();

  const index = Number.isInteger(candidate.index)
    ? Math.max(0, Math.min(Number(candidate.index), entries.length - 1))
    : entries.length - 1;
  return { entries, index, ...(recentPaths.length ? { recentPaths } : {}) };
}
