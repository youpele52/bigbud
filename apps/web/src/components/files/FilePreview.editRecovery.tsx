import { Button } from "../ui/button";
import type { FileEditDraft } from "./fileEditDrafts";
import { retryFileEditDraft, saveFileEditDraftAsUtf8 } from "./fileEditDrafts";
import { requestFileEditCheckDisk } from "./fileEditDrafts.refusalReads";
import { FilePreviewEditCompare } from "./FilePreview.editCompare";

interface FilePreviewEditRecoveryProps {
  readonly eligible: boolean;
  readonly draft: FileEditDraft | null;
  readonly draftKey: string;
  readonly editing: boolean;
  /** Why the file is read only (shown on hover), when it is. */
  readonly readOnlyCopy: string | null;
  readonly onRefresh: () => void | Promise<void>;
}

export function FilePreviewEditRecovery({
  eligible,
  draft,
  draftKey,
  editing,
  readOnlyCopy,
  onRefresh,
}: FilePreviewEditRecoveryProps) {
  if (!eligible || !draft) {
    return readOnlyCopy ? (
      <span className="text-xs text-muted-foreground" title={readOnlyCopy}>
        Read only
      </span>
    ) : null;
  }
  return (
    <>
      {draft.status === "error" && draft.saveAsUtf8 ? (
        <Button size="xs" variant="ghost" onClick={() => saveFileEditDraftAsUtf8(draftKey)}>
          Save as UTF-8
        </Button>
      ) : null}
      {draft.status === "error" ? (
        <>
          <Button
            size="xs"
            variant="ghost"
            onClick={() => {
              requestFileEditCheckDisk(draftKey);
              void onRefresh();
            }}
          >
            Check disk
          </Button>
          <Button
            size="xs"
            variant="ghost"
            disabled={!draft.retryAllowed}
            onClick={() => retryFileEditDraft(draftKey)}
          >
            Retry save
          </Button>
        </>
      ) : null}
      {draft.status === "conflict" && !draft.diskVerified ? (
        <Button size="xs" variant="ghost" onClick={() => void onRefresh()}>
          Refresh file
        </Button>
      ) : null}
      {draft.status === "conflict" && draft.diskVerified && !editing ? (
        <FilePreviewEditCompare draft={draft} draftKey={draftKey} />
      ) : null}
    </>
  );
}
