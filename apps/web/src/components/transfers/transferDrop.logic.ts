export const REMOTE_TO_REMOTE_REFUSAL =
  "Copying between two remote workspaces isn't supported yet. Download it first, then upload.";

export const REMOTE_TO_LOCAL_TERMINAL_REFUSAL =
  "This item is on a remote host, so its path can't be used in a local terminal. Download it first.";

export type TransferDropRoute = "same-host" | "upload" | "download" | "refuse";

export function workspaceRelativePath(workspaceRoot: string, absolutePath: string): string | null {
  const root = workspaceRoot.replace(/\/+$/, "") || "/";
  if (absolutePath === root) return "";
  const prefix = root === "/" ? "/" : `${root}/`;
  return absolutePath.startsWith(prefix) ? absolutePath.slice(prefix.length) : null;
}

export function routeTransferDrop(input: {
  readonly sourceExecutionTargetId?: string | null;
  readonly destinationExecutionTargetId?: string | null;
  readonly destinationIsLocal: boolean;
}): TransferDropRoute {
  const sourceRemote = Boolean(input.sourceExecutionTargetId);
  const destinationRemote = Boolean(input.destinationExecutionTargetId);
  if (sourceRemote && input.destinationIsLocal) return "download";
  if (!sourceRemote && !destinationRemote) return "same-host";
  if (!sourceRemote && destinationRemote) return "upload";
  if (destinationRemote) {
    return input.sourceExecutionTargetId === input.destinationExecutionTargetId
      ? "same-host"
      : "refuse";
  }
  return input.destinationIsLocal ? "download" : "upload";
}
