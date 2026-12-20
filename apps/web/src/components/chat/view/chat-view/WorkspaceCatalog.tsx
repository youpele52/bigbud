import { WorkspacePathPicker } from "./WorkspaceCatalog.path";
import type { ThreadId } from "@bigbud/contracts/core/baseSchemas";
import type { WorkspaceCatalogPage } from "@bigbud/contracts/server/rpc.workspaceAccess.ts";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import type { WorkspaceAccessApi, WorkspaceReferenceEntry } from "~/rpc/workspaceAccess";

interface Props {
  threadId: ThreadId;
  api: WorkspaceAccessApi;
  attach: (entry: WorkspaceReferenceEntry) => void;
  close: () => void;
}

// Mounted for the current thread only while the project chooser is open.
export function WorkspaceCatalog({ threadId, api, attach, close }: Props) {
  const [pathMode, setPathMode] = useState(false);
  const [worktreePath, setTree] = useState("");
  const [relativeFile, setFile] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState<WorkspaceCatalogPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const sequence = useRef(0);
  const selecting = useRef(false);
  const invalidate = useCallback(() => {
    sequence.current++;
  }, []);
  useEffect(() => {
    if (pathMode) return;
    const request = ++sequence.current;
    setError(null);
    setPage(null);
    const timeout = setTimeout(
      () => {
        if (!api.catalog) return;
        void api.catalog({ threadId, query }).then(
          (result) => {
            if (sequence.current !== request) return;
            if (!result || result.threadId !== threadId)
              setError("Project references are unavailable for this chat.");
            else setPage(result);
          },
          () => {
            if (sequence.current === request) setError("Could not load projects.");
          },
        );
      },
      query ? 200 : 0,
    );
    return () => {
      clearTimeout(timeout);
      invalidate();
    };
  }, [api, invalidate, query, revision, threadId, pathMode]);

  async function choose(choice: WorkspaceCatalogPage["choices"][number]) {
    if (!api.selectProject || selecting.current || !page?.choices.includes(choice)) return;
    selecting.current = true;
    setPending(choice.choiceId);
    const request = ++sequence.current;
    try {
      const result = await api.selectProject({
        threadId,
        choiceId: choice.choiceId,
        ...(worktreePath ? { worktreePath } : {}),
        ...(relativeFile ? { relativeFile } : {}),
      });
      if (sequence.current !== request) return;
      const entry = result?.entry;
      const directory = worktreePath || choice.path;
      const expectedPath = relativeFile
        ? `${directory.replace(/\/$/u, "")}/${relativeFile}`
        : directory;
      if (
        result?.threadId !== threadId ||
        !entry ||
        entry.name !== (relativeFile ? relativeFile.split("/").at(-1) : choice.name) ||
        entry.path !== expectedPath ||
        entry.entryKind !== (relativeFile ? "file" : "directory") ||
        entry.workspace.kind !== (worktreePath ? "worktree" : relativeFile ? "path" : "project") ||
        !entry.workspace.destinationId.startsWith("catalog:") ||
        entry.workspace.hostLabel !== choice.hostLabel
      )
        throw new Error("Changed project");
      attach(entry);
      close();
    } catch {
      if (sequence.current === request)
        setError(
          worktreePath || relativeFile
            ? "Could not verify the file or existing worktree. Check its path and refresh."
            : "That project changed or is no longer available. Refresh to choose again.",
        );
    } finally {
      if (sequence.current === request) {
        selecting.current = false;
        setPending(null);
      }
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          invalidate();
          close();
        }
      }}
    >
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{pathMode ? "Reference a path" : "Reference a project"}</DialogTitle>
          <DialogDescription>
            Choose the host and target. A reference identifies it without sharing files or granting
            access.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel className="space-y-3">
          {pathMode && api.selectPath ? (
            <WorkspacePathPicker
              threadId={threadId}
              select={api.selectPath}
              attach={(entry) => {
                attach(entry);
                close();
              }}
              back={() => setPathMode(false)}
            />
          ) : (
            <>
              {api.selectPath && (
                <Button
                  variant="outline"
                  type="button"
                  size="sm"
                  disabled={pending !== null}
                  onClick={() => {
                    invalidate();
                    setPathMode(true);
                  }}
                >
                  Enter an absolute file or folder path
                </Button>
              )}
              <Input
                aria-label="Search projects"
                placeholder="Search projects"
                maxLength={96}
                disabled={pending !== null}
                value={query}
                onChange={(event) => {
                  invalidate();
                  setPage(null);
                  setQuery(event.target.value);
                }}
              />
              <details
                className="space-y-2 text-sm"
                open={!!(relativeFile || worktreePath) || undefined}
              >
                <summary className="cursor-pointer text-muted-foreground">
                  Reference a file or existing worktree
                </summary>
                <Input
                  aria-label="Existing worktree path"
                  placeholder="Existing worktree absolute path (optional)"
                  value={worktreePath}
                  maxLength={4096}
                  disabled={pending !== null}
                  onChange={(e) => setTree(e.target.value)}
                />
                <Input
                  aria-label="File relative to project or worktree"
                  placeholder="File within the project or worktree (optional)"
                  value={relativeFile}
                  maxLength={4096}
                  disabled={pending !== null}
                  onChange={(e) => setFile(e.target.value)}
                />
                <p className="text-xs text-muted-foreground">
                  Select the matching project below to verify the path. This won’t change your
                  checkout.
                </p>
              </details>
              {error ? (
                <div className="space-y-2">
                  <p role="alert" className="text-sm text-amber-600 dark:text-amber-400">
                    {error}
                  </p>
                  <Button variant="outline" size="sm" onClick={() => setRevision((n) => n + 1)}>
                    Refresh
                  </Button>
                </div>
              ) : !page ? (
                <p role="status" className="text-sm text-muted-foreground">
                  Loading projects…
                </p>
              ) : (
                <>
                  <div className="max-h-72 space-y-1 overflow-y-auto">
                    {page.choices.length ? (
                      page.choices.map((choice) => (
                        <Button
                          type="button"
                          variant="ghost"
                          className="h-auto w-full justify-start py-2 text-left whitespace-normal"
                          key={choice.choiceId}
                          disabled={pending !== null}
                          onClick={() => void choose(choice)}
                        >
                          <span className="min-w-0 break-all">
                            <span className="block text-sm">
                              {choice.hostLabel} · {choice.name}
                            </span>
                            <span className="block text-xs text-muted-foreground">
                              {choice.path}
                            </span>
                            {pending === choice.choiceId && (
                              <span className="text-xs text-blue-600">Verifying project…</span>
                            )}
                          </span>
                        </Button>
                      ))
                    ) : (
                      <p className="text-sm text-muted-foreground">No available projects match.</p>
                    )}
                  </div>
                  {page.truncated && (
                    <p className="text-xs text-muted-foreground">
                      More projects may match. Refine your search.
                    </p>
                  )}
                </>
              )}
            </>
          )}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
