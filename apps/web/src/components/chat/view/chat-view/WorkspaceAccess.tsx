import { PendingUserInputChoice } from "@bigbud/ui/pendingUserInputChoice";
import { lazy, memo, type ReactNode, Suspense, useMemo, useState } from "react";
import type { WorkspaceProposal } from "@bigbud/contracts/orchestration/orchestration.workspaceAccess.ts";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useTheme } from "~/hooks/useTheme";
import { resolveDiffThemeName } from "~/lib/diffRendering";
import type {
  WorkspaceAccessApi,
  WorkspaceAccessSnapshot,
  WorkspaceReferenceEntry,
} from "~/rpc/workspaceAccess";
import { useWsConnectionStatus } from "~/rpc/wsConnectionState";
import { Badge } from "~/components/ui/badge";
import { Progress, ProgressTrack, ProgressIndicator } from "~/components/ui/progress";
import { Button } from "~/components/ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleRowTrigger } from "~/components/ui/collapsible";
import { WorkspaceReferenceContext } from "../../composer/ComposerAttachmentMenu";
import type { ChatViewBaseState } from "./chat-view-base-state.hooks";
import { attachPathReference } from "./chat-view-interactions.files.hooks";
import { WorkspaceCatalog } from "./WorkspaceCatalog";
import { wantsIsolation } from "../ChatView.workspaceIsolation";
import { useWorkspaceAccessErrorToast } from "./WorkspaceAccess.errorToast";
import { readWorkspaceAccessApi, useWorkspaceAccess } from "./WorkspaceAccess.hooks";

type Task = NonNullable<WorkspaceAccessSnapshot["task"]>;
type Question = NonNullable<Task["question"]>;

function Destination({
  target,
}: {
  target: Pick<Task["grants"][number], "operation" | "hostIdentity" | "path">;
}) {
  return (
    <span className="min-w-0 break-all text-sm">
      {target.operation} · <bdi>{target.hostIdentity}</bdi>
      <bdi className="block whitespace-pre-wrap font-mono text-xs text-muted-foreground">
        {target.path}
      </bdi>
    </span>
  );
}

function WorkspaceQuestion({
  question,
  disabled,
  answer,
}: {
  question: Question;
  disabled: boolean;
  answer: (optionId: string) => void;
}) {
  const [selected, setSelected] = useState<string>();
  return (
    <fieldset disabled={disabled} className="space-y-1">
      <legend className="text-sm font-medium">{question.prompt}</legend>
      {question.options.map((option) => (
        <PendingUserInputChoice
          key={option.optionId}
          name={question.questionId}
          type="radio"
          checked={selected === option.optionId}
          disabled={disabled}
          onToggle={() => setSelected(option.optionId)}
          className="block cursor-pointer rounded-lg border p-2 has-checked:border-primary has-checked:bg-primary/10 has-focus-visible:ring-2"
        >
          <Destination target={option} />
        </PendingUserInputChoice>
      ))}
      <Button
        size="xs"
        type="button"
        disabled={disabled || selected === undefined}
        onClick={() => {
          if (selected !== undefined) answer(selected);
        }}
      >
        Answer
      </Button>
    </fieldset>
  );
}

const ProposalDiff = lazy(async () => ({
  default: (await import("@pierre/diffs/react")).MultiFileDiff,
}));

// The contract bounds text size. Also bound line-diff work and avoid rendering partial edits.
const MAX_PREVIEW_LINES = 1000;
function canPreview(text: string) {
  return (
    text.split("\n", MAX_PREVIEW_LINES + 1).length <= MAX_PREVIEW_LINES && !text.includes("\0")
  );
}

const ProposalReview = memo(function ProposalReview({
  hostIdentity,
  path,
  original,
  replacement,
}: WorkspaceProposal) {
  const { resolvedTheme } = useTheme();
  const [copyFailed, setCopyFailed] = useState(false);
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    onError: () => setCopyFailed(true),
    onCopy: () => setCopyFailed(false),
  });
  const diff = useMemo(() => {
    if (original === replacement) return <p>No changes proposed.</p>;
    if (!canPreview(original) || !canPreview(replacement)) {
      return (
        <p>Inline preview unavailable for binary text or files over {MAX_PREVIEW_LINES} lines.</p>
      );
    }
    return (
      <Suspense fallback={<p role="status">Loading diff…</p>}>
        <ProposalDiff
          disableWorkerPool
          oldFile={{ name: "proposal.txt", contents: original }}
          newFile={{ name: "proposal.txt", contents: replacement }}
          options={{
            disableFileHeader: true,
            diffStyle: "unified",
            lineDiffType: "none",
            overflow: "scroll",
            theme: resolveDiffThemeName(resolvedTheme),
            themeType: resolvedTheme,
          }}
        />
      </Suspense>
    );
  }, [original, replacement, resolvedTheme]);
  return (
    <section
      aria-label={`Proposed edit: ${hostIdentity} · ${path}`}
      className="space-y-2 border-t pt-2"
    >
      <Destination target={{ hostIdentity, path, operation: "Proposed edit" }} />
      <p>The original file has not been modified.</p>
      {diff}
      {replacement.length === 0 ? (
        <p>The proposed file is empty.</p>
      ) : (
        <Button
          type="button"
          size="xs"
          variant="outline"
          onClick={() => copyToClipboard(replacement)}
        >
          {isCopied ? "Copied" : "Copy proposed text"}
        </Button>
      )}
      {copyFailed ? <p role="alert">Could not copy the proposed text.</p> : null}
      <p className="text-xs text-muted-foreground">
        To save a separate file, ask for a new output path and specify the host and absolute path.
      </p>
    </section>
  );
});

const activityTone = {
  reserved: "info",
  dispatched: "info",
  succeeded: "success",
  failed: "error",
  unavailable: "warning",
  unknown: "warning",
  revoked: "warning",
  conflict: "warning",
} as const;

export function WorkspaceAccessPanel({
  state,
  connecting,
}: {
  state: ReturnType<typeof useWorkspaceAccess>;
  connecting: boolean;
}) {
  const { snapshot, error, pending, submit, retry } = state;
  const task = snapshot?.task;
  const disabled = pending || connecting || Boolean(error);
  const checking = error?.kind === "check" && error.manual === "checking";
  if (!task && !snapshot?.activities.length) return null;
  const proposals = snapshot?.proposals ?? (snapshot?.proposal ? [snapshot.proposal] : []);
  return (
    <section
      aria-label="Workspace access"
      aria-busy={pending}
      className="mx-auto mb-2 max-h-[35vh] max-w-[52rem] space-y-2 overflow-auto rounded-xl border bg-card p-2 text-sm"
    >
      {task?.question ? (
        <WorkspaceQuestion
          key={`${task.taskId}:${task.revision}:${task.question.questionId}`}
          question={task.question}
          disabled={disabled}
          answer={submit}
        />
      ) : null}
      {task ? (
        <Collapsible key={task.taskId}>
          <CollapsibleRowTrigger className="w-full text-sm">
            Workspace access ({task.grants.length})
            <Badge
              variant={
                task.status === "suspended" || task.status === "pending" ? "warning" : "info"
              }
            >
              {task.status}
            </Badge>
          </CollapsibleRowTrigger>
          <CollapsiblePanel>
            {task.grants.map((grant) => (
              <div
                key={JSON.stringify([grant.hostIdentity, grant.path, grant.scope, grant.operation])}
                className="flex items-start justify-between gap-2 py-1"
              >
                <Destination target={grant} />
                <Badge variant="outline">{grant.scope}</Badge>
              </div>
            ))}
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={disabled}
              onClick={() => void submit()}
            >
              Revoke task access
            </Button>
          </CollapsiblePanel>
        </Collapsible>
      ) : null}
      {task && error ? (
        // The toast reports the failure; this only explains the disabled controls once it is closed.
        <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
          {checking ? "Checking workspace access…" : "Paused until workspace access is checked."}
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={checking || connecting || pending}
            onClick={retry}
          >
            Check access again
          </Button>
        </div>
      ) : null}
      {!disabled && task?.status === "active"
        ? proposals.map((proposal) => (
            <ProposalReview
              key={JSON.stringify([
                task.taskId,
                "destinationId" in proposal
                  ? proposal.destinationId
                  : [proposal.hostIdentity, proposal.path],
                proposal.version,
              ])}
              {...proposal}
            />
          ))
        : null}
      {snapshot?.activities.map((activity) => (
        <div key={activity.invocationId} className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <Destination target={activity} />
            {activity.status === "dispatched" && activity.progress && !disabled && (
              <div className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
                <Progress
                  aria-label="Copy progress"
                  className="min-w-0 flex-1"
                  value={
                    activity.progress.total
                      ? Math.floor((100 * activity.progress.bytes) / activity.progress.total)
                      : 0
                  }
                >
                  <ProgressTrack>
                    <ProgressIndicator className="bg-info" />
                  </ProgressTrack>
                </Progress>
                <span className="shrink-0">
                  {activity.progress.bytes.toLocaleString()} /{" "}
                  {activity.progress.total.toLocaleString()} bytes
                </span>
                <Button
                  size="xs"
                  type="button"
                  variant="outline"
                  disabled={!task}
                  onClick={() => void submit()}
                >
                  Cancel copy
                </Button>
              </div>
            )}
          </div>
          <Badge variant={activityTone[activity.status]}>
            {activity.status === "unknown" ? "Outcome unknown" : activity.status}
          </Badge>
        </div>
      ))}
    </section>
  );
}

interface WorkspaceAccessProps {
  base: ChatViewBaseState;
  focus: () => void;
  children: ReactNode;
}

export function WorkspaceAccess(props: WorkspaceAccessProps) {
  const api =
    props.base.isServerThread || props.base.isLocalDraftThread
      ? readWorkspaceAccessApi()
      : undefined;
  return api ? (
    <ConnectedWorkspaceAccess key={props.base.threadId} {...props} api={api} />
  ) : (
    props.children
  );
}

function ConnectedWorkspaceAccess({
  base,
  focus,
  children,
  api,
}: WorkspaceAccessProps & { api: WorkspaceAccessApi }) {
  const connection = useWsConnectionStatus();
  const connecting =
    base.isConnecting || connection.phase === "connecting" || connection.phase === "disconnected";
  const state = useWorkspaceAccess(
    base.isServerThread ? api : undefined,
    base.threadId,
    connecting,
  );
  useWorkspaceAccessErrorToast(state, base.threadId);
  const [choosing, setChoosing] = useState(false);
  const draft = base.isLocalDraftThread;
  const catalog = Boolean(
    !connecting &&
    api.catalog &&
    api.selectProject &&
    base.runtimeMode === "approval-required" &&
    !base.composerDraft.shellMode &&
    (draft || wantsIsolation(base.threadId) || state.snapshot),
  );
  const entries = !connecting && !state.error ? state.snapshot?.references : undefined;
  const { composerFilesRef, composerImages, addComposerFile } = base;
  const references = useMemo(
    () =>
      entries || catalog
        ? {
            entries: entries ?? [],
            draft,
            ...(catalog ? { openCatalog: () => setChoosing(true) } : {}),
            attach(entry: WorkspaceReferenceEntry) {
              attachPathReference(
                { composerFilesRef, composerImages, addComposerFile },
                entry,
                entry.workspace,
              );
              focus();
            },
          }
        : null,
    [entries, catalog, draft, composerFilesRef, composerImages, addComposerFile, focus],
  );
  return (
    <>
      {base.isServerThread && <WorkspaceAccessPanel state={state} connecting={connecting} />}
      {catalog && choosing && references && (
        <WorkspaceCatalog
          threadId={base.threadId}
          api={api}
          attach={references.attach}
          close={() => setChoosing(false)}
        />
      )}
      <WorkspaceReferenceContext.Provider value={references}>
        {children}
      </WorkspaceReferenceContext.Provider>
    </>
  );
}
