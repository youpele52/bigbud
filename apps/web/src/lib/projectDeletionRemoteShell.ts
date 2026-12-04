/**
 * Recovery for a project (workspace) removal held by unverifiable direct SSH/WSL shell records.
 * Removing a project deletes every thread as a subtree, so the record usually sits on a nested
 * thread the cascade's failure does not name; the thread-scoped offer cannot see it. When the
 * server reports the removal failed, this inspects the whole project and, if records hold it,
 * replaces the shared failure toast with an amber, actionable one: "Forget remote shell and
 * remove" asks for confirmation (naming the hosts), forgets the records of every thread in the
 * project, then retries the removal. Nothing is forgotten without that confirmation.
 *
 * @module projectDeletionRemoteShell
 */
import type { NativeApi, OrchestrationEvent, ProjectId } from "@bigbud/contracts";
import type { TerminalProjectRetainedShellOwners } from "@bigbud/contracts/workspace/terminal.shellOwners.ts";

import { toastManager } from "~/components/ui/toast";
import { newCommandId } from "~/lib/utils";
import { dispatchCommandWithOutcomeRecovery } from "~/lib/orchestrationCommandRecovery";
import { THREAD_DELETION_FAILED_TOAST_ID } from "~/logic/orchestration/thread-deletion.logic";
import { readNativeApi } from "~/rpc/nativeApi";
import { useStore } from "~/stores/main";
import {
  claimDeletionToast,
  joinNoticeParagraphs,
  legacyRemoteShellNotice,
  ownsDeletionToast,
  remoteShellHostsLabel,
  remoteShellMayStillRunNotice,
} from "~/lib/remoteShellForget.copy";

export const FORGET_PROJECT_REMOTE_SHELL_ACTION_LABEL = "Forget remote shell and remove";

type ProjectShellOwners = Pick<
  TerminalProjectRetainedShellOwners,
  "hosts" | "count" | "legacyCount" | "threadCount"
>;

const toastOwner = (projectId: ProjectId) => `project:${projectId}`;
/** The workspace as the sidebar names it, quoted; generic when it is not loaded. */
const workspaceLabel = (projectName: string | undefined) =>
  projectName ? `"${projectName}"` : "this workspace";

export function forgetProjectRemoteShellConfirmMessage(
  projectName: string | undefined,
  owners: ProjectShellOwners,
): string {
  const threads = owners.threadCount === 1 ? "one of its threads" : `${owners.threadCount} threads`;
  return joinNoticeParagraphs([
    `Forget the remote shell on ${remoteShellHostsLabel(owners.hosts)} and remove ${workspaceLabel(projectName)}?`,
    remoteShellMayStillRunNotice(owners.hosts),
    legacyRemoteShellNotice(owners.legacyCount),
    `bigbud forgets the records holding ${threads}, then removes the workspace again.`,
  ]);
}

export function projectRemoteShellBlockedToast(
  projectName: string | undefined,
  owners: ProjectShellOwners,
) {
  const threads = owners.threadCount === 1 ? "a thread" : `${owners.threadCount} threads`;
  return {
    id: THREAD_DELETION_FAILED_TOAST_ID,
    type: "warning" as const,
    title: projectName ? `"${projectName}" was not removed` : "Workspace was not removed",
    description: joinNoticeParagraphs([
      `A remote shell on ${remoteShellHostsLabel(owners.hosts)} that bigbud cannot verify is ` +
        `holding ${threads} in this workspace, so the workspace was kept.`,
      legacyRemoteShellNotice(owners.legacyCount),
    ]),
  };
}

/** Re-sends a person's removal of one project. */
export async function retryProjectRemoval(projectId: ProjectId): Promise<void> {
  const api = readNativeApi();
  if (!api) return;
  await dispatchCommandWithOutcomeRecovery(api, {
    type: "project.delete",
    commandId: newCommandId(),
    projectId,
  });
}

export async function forgetProjectRemoteShellAndRemove(input: {
  readonly api: Pick<NativeApi, "dialogs" | "terminal">;
  readonly projectId: ProjectId;
  readonly projectName: string | undefined;
  readonly owners: ProjectShellOwners;
  readonly retryRemove: () => Promise<void>;
}): Promise<boolean> {
  const forget = input.api.terminal.forgetProjectRetainedShellOwners;
  if (!forget) return false;
  const message = forgetProjectRemoteShellConfirmMessage(input.projectName, input.owners);
  if (!(await input.api.dialogs.confirm(message))) return false;
  toastManager.close(THREAD_DELETION_FAILED_TOAST_ID);
  try {
    await forget({ projectId: input.projectId });
    await input.retryRemove();
    return true;
  } catch (error) {
    toastManager.add({
      id: THREAD_DELETION_FAILED_TOAST_ID,
      type: "error",
      title: "Could not forget the remote shell",
      description: error instanceof Error ? error.message : "The workspace was not removed.",
    });
    return false;
  }
}

/**
 * Called when the server reports a project removal failed. Inspects the whole project; when
 * remote shell records hold it, shows the actionable amber toast in the shared slot (replacing
 * the cascade's "Thread was not deleted" notice). Otherwise leaves that notice as it is.
 */
export async function offerForgetProjectRemoteShell(input: {
  readonly projectId: ProjectId;
  readonly projectName: string | undefined;
  readonly retryRemove?: () => Promise<void>;
}): Promise<void> {
  claimDeletionToast(toastOwner(input.projectId));
  const api = readNativeApi();
  const inspect = api?.terminal?.projectRetainedShellOwners;
  if (!api || !inspect) return;
  const owners = await inspect({ projectId: input.projectId }).catch(() => null);
  // Another failure may have taken over the toast while the records were being read.
  if (!owners || owners.count === 0 || !ownsDeletionToast(toastOwner(input.projectId))) return;
  const retryRemove = input.retryRemove ?? (() => retryProjectRemoval(input.projectId));
  toastManager.add({
    ...projectRemoteShellBlockedToast(input.projectName, owners),
    timeout: 0,
    actionProps: {
      children: FORGET_PROJECT_REMOTE_SHELL_ACTION_LABEL,
      onClick: () => {
        void forgetProjectRemoteShellAndRemove({ api, ...input, owners, retryRemove });
      },
    },
  });
}

/** Offers the project-wide recovery for each project whose removal this batch reported failed. */
export function notifyFailedProjectDeletions(input: {
  readonly events: ReadonlyArray<OrchestrationEvent>;
  readonly projectName?: (projectId: ProjectId) => string | undefined;
}): void {
  const projectName =
    input.projectName ??
    ((projectId: ProjectId) =>
      useStore.getState().projects.find((project) => project.id === projectId)?.name);
  const failed = new Set<ProjectId>();
  for (const event of input.events)
    if (event.type === "project.deletion-failed") failed.add(event.payload.projectId);
  for (const projectId of failed) {
    void offerForgetProjectRemoteShell({
      projectId,
      projectName: projectName(projectId),
    });
  }
}
