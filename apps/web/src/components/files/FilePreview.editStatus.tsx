import type { SshErrorDetails } from "@bigbud/contracts/server/server.sshErrorDetails";

import { SshErrorDetailsDisclosure } from "../remote/SshErrorDetails";
import type { FileEditDraft } from "./fileEditDrafts";

interface FilePreviewEditStatusProps {
  readonly draft: FileEditDraft | null;
  readonly eligible: boolean;
  readonly readError: string | null;
  /** The server's structured SSH specifics for `readError`. */
  readonly readErrorSshDetails?: SshErrorDetails | null | undefined;
  readonly executionTargetId?: string | undefined;
}

export function FilePreviewEditStatus({
  draft,
  eligible,
  readError,
  readErrorSshDetails,
  executionTargetId,
}: FilePreviewEditStatusProps) {
  if (!eligible || !draft) return null;
  return (
    <>
      {readError ? (
        <div role="alert" className="border-b border-border px-3 py-1 text-xs text-destructive">
          {readError} Showing your in-memory copy; verify the file when the connection returns.
          <SshErrorDetailsDisclosure
            details={readErrorSshDetails}
            executionTargetId={executionTargetId}
          />
        </div>
      ) : null}
      {draft.status === "error" || draft.status === "conflict" ? (
        <div role="alert" className="border-b border-border px-3 py-1 text-xs text-warning">
          {draft.message}
          <SshErrorDetailsDisclosure
            details={draft.sshDetails}
            executionTargetId={executionTargetId}
          />
        </div>
      ) : null}
    </>
  );
}
