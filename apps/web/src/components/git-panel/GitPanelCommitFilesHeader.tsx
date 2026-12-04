import type { GitCommitFileStat } from "@bigbud/contracts";

/**
 * The commit file list's summary line: how many files changed and their combined line totals,
 * matching the per-file statistics below it. Wraps to stacked lines where space runs out.
 */
export function GitPanelCommitFilesHeader({ files }: { files: ReadonlyArray<GitCommitFileStat> }) {
  const { insertions, deletions } = files.reduce(
    (total, file) => ({
      insertions: total.insertions + file.insertions,
      deletions: total.deletions + file.deletions,
    }),
    { insertions: 0, deletions: 0 },
  );
  return (
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-border/60 px-3 py-1.5 text-sm">
      <span className="text-foreground">
        <span className="tabular-nums">{files.length}</span>{" "}
        <span className="font-semibold">
          {files.length === 1 ? "Changed file" : "Changed files"}
        </span>
      </span>
      <span className="ml-auto flex items-center gap-2 tabular-nums">
        <span className="text-success">+{insertions}</span>
        <span className="text-destructive">−{deletions}</span>
      </span>
    </div>
  );
}
