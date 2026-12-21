import { Comment03Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useNavigate } from "@tanstack/react-router";
import { FolderIcon } from "lucide-react";
import type {
  ChatFileAttachment,
  ChatPathAttachment,
  ChatProjectAttachment,
  ChatThreadAttachment,
} from "../../../models/types/app.types";
import { resolveMarkdownFileLinkTarget } from "../../../utils/markdown";
import { cn } from "~/lib/utils";
import { useStore } from "~/stores/main";
import { useSideChatStore } from "~/stores/sideChat";
import {
  ChatFileTargetContextMenu,
  useChatFileTargetContextMenu,
} from "../common/ChatFileTargetContextMenu";
import { ActivityAccordion } from "../common/ActivityAccordion";
import { ProjectReferenceLocationBadge } from "../common/ProjectReferenceLocationBadge";
import { VscodeEntryIcon } from "../common/VscodeEntryIcon";
import type { ExecutionTargetId } from "@bigbud/contracts/core/baseSchemas";
import { openChatFileTarget } from "../common/chatFileTargets";
import { useFileOpenTarget } from "../../files/fileOpenTarget.context";

type UserFileReference = ChatFileAttachment | ChatPathAttachment;
type UserFileWithSourcePath = ChatFileAttachment & { sourcePath: string };
type VscodeIconTheme = "light" | "dark";

/** Thread and project reference chips on a user message; threads open on click. */
export function UserReferenceChips(props: {
  threads: ReadonlyArray<ChatThreadAttachment>;
  projects?: ReadonlyArray<ChatProjectAttachment>;
}) {
  const navigate = useNavigate();
  const projects = props.projects ?? [];

  if (props.threads.length === 0 && projects.length === 0) return null;

  return (
    <div className="mb-2 flex flex-wrap gap-1.5">
      {[
        ...props.threads.map((thread) => (
          <button
            type="button"
            key={thread.id}
            className="flex min-w-0 max-w-[180px] cursor-pointer items-center gap-1.5 rounded-md border border-border/50 bg-background/40 px-1.5 py-1 text-left transition-colors hover:bg-background/60"
            title={`Open thread: ${thread.title}`}
            onClick={() => {
              const targetThread = useStore
                .getState()
                .threads.find((entry) => entry.id === thread.threadId);
              if (targetThread?.purpose === "side-chat" && targetThread.deletingAt == null) {
                useSideChatStore.getState().show(targetThread.id);
                return;
              }
              void navigate({ to: "/$threadId", params: { threadId: thread.threadId } });
            }}
          >
            <HugeiconsIcon
              aria-hidden="true"
              className="size-3 shrink-0 opacity-60"
              icon={Comment03Icon}
              size={12}
              strokeWidth={1.5}
            />
            <span className="min-w-0 truncate text-[11px] text-muted-foreground/60">
              {thread.title}
            </span>
          </button>
        )),
        ...projects.map((project) => (
          <div
            key={project.id}
            className="flex min-w-0 max-w-[220px] items-center gap-1.5 rounded-md border border-border/50 bg-background/40 px-1.5 py-1"
            title={`Project: ${project.title}`}
          >
            <FolderIcon aria-hidden="true" className="size-3 shrink-0 opacity-60" />
            <span className="min-w-0 truncate text-[11px] text-muted-foreground/60">
              {project.title}
            </span>
            <ProjectReferenceLocationBadge projectId={project.projectId} />
          </div>
        )),
      ]}
    </div>
  );
}

function openChatFilePath(
  path: string,
  markdownCwd: string | undefined,
  kind: "file" | "directory",
  executionTargetId: ExecutionTargetId | undefined,
): void {
  const targetPath = resolveMarkdownFileLinkTarget(path, markdownCwd);
  if (!targetPath) return;
  openChatFileTarget(targetPath, markdownCwd, kind, executionTargetId);
}

export function UserFileReferenceChips(props: {
  files: ReadonlyArray<UserFileReference>;
  markdownCwd: string | undefined;
  resolvedTheme: VscodeIconTheme;
}) {
  const { contextMenuState, hideContextMenu, showContextMenu } = useChatFileTargetContextMenu();
  const fileOpenTarget = useFileOpenTarget();

  if (props.files.length === 0) return null;

  return (
    <>
      <div className="mb-2 flex flex-wrap gap-1.5">
        {props.files.map((file) => {
          const filePath = file.type === "path" ? file.path : file.sourcePath;
          const workspace = file.type === "path" ? file.workspace : undefined;
          const fileTargetPath =
            filePath && !workspace
              ? resolveMarkdownFileLinkTarget(filePath, props.markdownCwd)
              : null;
          const kind =
            file.type === "path" && file.entryKind === "directory" ? "directory" : "file";
          return (
            <div
              key={file.id}
              className={cn(
                "flex min-w-0 max-w-[180px] items-center gap-1.5 rounded-md border border-border/50 bg-background/40 px-1.5 py-1",
                fileTargetPath && "cursor-pointer",
              )}
              title={fileTargetPath ? "Double-click to open" : undefined}
              onDoubleClick={
                fileTargetPath
                  ? (event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      openChatFilePath(fileTargetPath, props.markdownCwd, kind, fileOpenTarget);
                    }
                  : undefined
              }
              onContextMenu={
                fileTargetPath
                  ? (event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      showContextMenu({
                        targetPath: fileTargetPath,
                        workspaceRoot: props.markdownCwd,
                        kind,
                        x: event.clientX,
                        y: event.clientY,
                      });
                    }
                  : undefined
              }
            >
              <VscodeEntryIcon
                pathValue={file.type === "path" ? file.path : (file.sourcePath ?? file.name)}
                kind={kind}
                theme={props.resolvedTheme}
                className="shrink-0"
              />
              <span
                className="min-w-0 truncate text-[11px] text-muted-foreground/60"
                title={
                  workspace
                    ? `${workspace.hostLabel} · ${filePath}`
                    : file.type === "path"
                      ? file.path
                      : file.name
                }
              >
                {workspace ? `${workspace.hostLabel} · ${file.name}` : file.name}
              </span>
            </div>
          );
        })}
      </div>
      <ChatFileTargetContextMenu contextMenuState={contextMenuState} onClose={hideContextMenu} />
    </>
  );
}

export function UserFileSourcePaths(props: {
  files: ReadonlyArray<UserFileWithSourcePath>;
  markdownCwd: string | undefined;
  resolvedTheme: VscodeIconTheme;
}) {
  const { contextMenuState, hideContextMenu, showContextMenu } = useChatFileTargetContextMenu();
  const fileOpenTarget = useFileOpenTarget();

  if (props.files.length === 0) return null;

  return (
    <>
      <ActivityAccordion
        variant="compact"
        title={
          props.files.length === 1 ? "1 attached file" : `${props.files.length} attached files`
        }
        className="mb-2"
        panelClassName="space-y-1 pl-1"
      >
        {props.files.map((file) => (
          <div
            key={`path-${file.id}`}
            className="flex min-w-0 cursor-pointer items-start gap-1.5"
            title="Double-click to open"
            onDoubleClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              openChatFilePath(file.sourcePath, props.markdownCwd, "file", fileOpenTarget);
            }}
            onContextMenu={(event) => {
              event.preventDefault();
              event.stopPropagation();
              const targetPath = resolveMarkdownFileLinkTarget(file.sourcePath, props.markdownCwd);
              if (!targetPath) return;
              showContextMenu({
                targetPath,
                workspaceRoot: props.markdownCwd,
                kind: "file",
                x: event.clientX,
                y: event.clientY,
              });
            }}
          >
            <VscodeEntryIcon
              pathValue={file.sourcePath}
              kind="file"
              theme={props.resolvedTheme}
              className="mt-0.5 shrink-0 opacity-50"
            />
            <div
              className="min-w-0 break-all text-[11px] text-muted-foreground/45"
              title={file.sourcePath}
            >
              {file.sourcePath}
            </div>
          </div>
        ))}
      </ActivityAccordion>
      <ChatFileTargetContextMenu contextMenuState={contextMenuState} onClose={hideContextMenu} />
    </>
  );
}
