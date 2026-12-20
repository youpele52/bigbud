import { useEffect, useRef, useState } from "react";
import type { ThreadId } from "@bigbud/contracts/core/baseSchemas";
import type { WorkspaceAccessApi, WorkspaceReferenceEntry } from "~/rpc/workspaceAccess";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";

// No browse RPC: the user chooses the host and names one exact target. A
// failed or stale lookup never changes the host or falls back to local input.
export function WorkspacePathPicker({
  threadId,
  select,
  attach,
  back,
}: {
  threadId: ThreadId;
  select: NonNullable<WorkspaceAccessApi["selectPath"]>;
  attach: (entry: WorkspaceReferenceEntry) => void;
  back: () => void;
}) {
  const [remote, setRemote] = useState(false);
  const [alias, setAlias] = useState("");
  const [folder, setFolder] = useState(false);
  const [path, setPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const generation = useRef(0);
  useEffect(
    () => () => {
      generation.current++;
    },
    [threadId],
  );
  const valid =
    path.startsWith("/") &&
    path.trim() === path &&
    !path.includes("\\") &&
    path
      .slice(1)
      .split("/")
      .every((p) => !!p && p !== "." && p !== "..") &&
    (!remote || /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,199}$/u.test(alias));
  async function verify() {
    if (!valid || busy) return;
    const request = ++generation.current;
    setBusy(true);
    setFailed(false);
    try {
      const entryKind = folder ? "directory" : "file";
      const result = await select({
        threadId,
        path,
        entryKind,
        target: remote ? { type: "remote", alias } : { type: "local" },
      });
      if (request !== generation.current) return;
      const entry = result?.entry;
      if (
        !entry ||
        result.threadId !== threadId ||
        entry.path !== path ||
        entry.name !== path.split("/").at(-1) ||
        entry.entryKind !== entryKind ||
        entry.workspace.kind !== "path" ||
        entry.workspace.hostLabel !== (remote ? `SSH · ${alias}` : "This computer") ||
        !entry.workspace.destinationId.startsWith("catalog:")
      )
        throw new Error("Unverified path");
      attach(entry);
    } catch {
      if (request === generation.current) setFailed(true);
    } finally {
      if (request === generation.current) setBusy(false);
    }
  }
  return (
    <div className="space-y-3 text-sm">
      <div className="flex gap-2" role="group" aria-label="Location">
        <Button
          type="button"
          size="sm"
          disabled={busy}
          aria-pressed={!remote}
          variant={remote ? "outline" : "default"}
          onClick={() => {
            setRemote(false);
            setFailed(false);
          }}
        >
          This computer
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={busy}
          aria-pressed={remote}
          variant={remote ? "default" : "outline"}
          onClick={() => {
            setRemote(true);
            setFailed(false);
          }}
        >
          Saved SSH host
        </Button>
      </div>
      {remote && (
        <Input
          aria-label="Saved host alias"
          maxLength={200}
          disabled={busy}
          value={alias}
          placeholder="Connected host alias"
          onChange={(e) => {
            setAlias(e.target.value);
            setFailed(false);
          }}
        />
      )}
      <div className="flex gap-2" role="group" aria-label="Target type">
        <Button
          type="button"
          size="sm"
          disabled={busy}
          aria-pressed={!folder}
          variant={folder ? "outline" : "default"}
          onClick={() => {
            setFolder(false);
            setFailed(false);
          }}
        >
          File
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={busy}
          aria-pressed={folder}
          variant={folder ? "default" : "outline"}
          onClick={() => {
            setFolder(true);
            setFailed(false);
          }}
        >
          Folder
        </Button>
      </div>
      <Input
        aria-label="Absolute path"
        value={path}
        maxLength={4096}
        disabled={busy}
        placeholder={folder ? "Absolute folder path" : "Absolute file path"}
        onChange={(e) => {
          setPath(e.target.value);
          setFailed(false);
        }}
      />
      <p className="text-xs text-muted-foreground">
        Use an existing path on the selected host. Only its identity is checked. No files are
        uploaded.
      </p>
      {failed && (
        <p role="alert" className="text-sm text-amber-600 dark:text-amber-400">
          Could not verify this path on the selected host. Check the connection, type and path.
        </p>
      )}
      <div className="flex justify-between gap-2">
        <Button
          variant="ghost"
          size="sm"
          type="button"
          onClick={() => {
            generation.current++;
            back();
          }}
        >
          Back to projects
        </Button>
        <Button size="sm" type="button" disabled={!valid || busy} onClick={() => void verify()}>
          {busy ? "Verifying…" : "Verify and attach"}
        </Button>
      </div>
    </div>
  );
}
