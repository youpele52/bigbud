import type { OrchestrationMessage } from "@bigbud/contracts";
import type { WorkspaceItemReference } from "@bigbud/contracts/orchestration/orchestration.attachments.ts";

/** e.g. `note, id note-1, global` or `kanban card, id card-1, project project-1`. */
function describeWorkspaceItem(item: WorkspaceItemReference): string {
  const kind = item.kind === "note" ? "note" : "kanban card";
  const scope = item.projectId === null ? "global" : `project ${item.projectId}`;
  return `${kind}, id ${item.id}, ${scope}`;
}

/**
 * Appends an `<attached_files>` XML block to provider input so the agent can
 * immediately see attached files (including path-reference attachments from
 * the in-app file browser) without relying on local source paths.
 */
export function appendFileAttachmentsToProviderInput(
  text: string,
  attachments: NonNullable<OrchestrationMessage["attachments"]>,
): string {
  const fileAttachments = attachments.filter(
    (attachment) => attachment.type === "file" || attachment.type === "path",
  );
  if (fileAttachments.length === 0) return text;

  const lines = fileAttachments.map((attachment) => {
    if (attachment.type === "path") {
      if (attachment.workspace)
        return "- Workspace reference (requires destination-aware access; not a local file attachment)";
      // workspaceItem is an untrusted client hint used only for labelling; access is
      // enforced by the workspace tools, which are scoped to thread.projectId.
      if (attachment.workspaceItem)
        return `- ${attachment.name} (${describeWorkspaceItem(attachment.workspaceItem)}) -> ${attachment.path}`;
      const kindLabel = attachment.entryKind === "directory" ? "directory" : "file";
      return `- ${attachment.name} (${kindLabel}, path reference) -> ${attachment.path}`;
    }
    if (attachment.workspaceItem && attachment.sourcePath)
      return `- ${attachment.name} (${describeWorkspaceItem(attachment.workspaceItem)}, attached) -> ${attachment.sourcePath}`;
    const head = `- ${attachment.name} (${attachment.mimeType}, ${attachment.sizeBytes} bytes)`;
    return head;
  });
  const block = `<attached_files>\n${lines.join("\n")}\n</attached_files>`;
  return text.length > 0 ? `${text}\n\n${block}` : block;
}

/** Workspace references stay server-side; never deliver them as provider files. */
export function selectProviderAttachments(
  normalizedAttachments: NonNullable<OrchestrationMessage["attachments"]>,
  provider: string,
) {
  return normalizedAttachments.filter(
    (attachment) =>
      attachment.type === "file" ||
      attachment.type === "image" ||
      (provider === "opencodeV2" && attachment.type === "path" && !attachment.workspace),
  );
}
