import { Button } from "../ui/button";

interface FilePreviewChangedOnDiskProps {
  readonly visible: boolean;
  readonly onReload: () => void;
}

/** A large file changed on disk: it isn't re-read by itself (E4b), so offer Reload. */
export function FilePreviewChangedOnDisk({ visible, onReload }: FilePreviewChangedOnDiskProps) {
  if (!visible) return null;
  return (
    <div
      role="status"
      className="flex items-center gap-2 border-b border-amber-500/30 bg-amber-500/10 px-3 py-1 text-xs text-amber-700 dark:text-amber-300"
    >
      <span className="min-w-0 flex-1">This file changed on disk.</span>
      <Button size="xs" variant="outline" onClick={onReload}>
        Reload
      </Button>
    </div>
  );
}
