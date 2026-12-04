import { EventId, ProjectId, type OrchestrationEvent } from "@bigbud/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

const nativeApi = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("~/rpc/nativeApi", () => ({ readNativeApi: () => nativeApi.current }));

import { toastManager } from "~/components/ui/toast";
import { THREAD_DELETION_FAILED_TOAST_ID } from "~/logic/orchestration/thread-deletion.logic";
import { claimDeletionToast } from "./remoteShellForget.copy";
import {
  FORGET_PROJECT_REMOTE_SHELL_ACTION_LABEL,
  forgetProjectRemoteShellAndRemove,
  forgetProjectRemoteShellConfirmMessage,
  notifyFailedProjectDeletions,
  offerForgetProjectRemoteShell,
  projectRemoteShellBlockedToast,
} from "./projectDeletionRemoteShell";

const projectId = ProjectId.makeUnsafe("remote-workspace");
const owners = { hosts: ["dev@box.example"], count: 2, legacyCount: 2, threadCount: 1 };

function projectDeletionFailed(): OrchestrationEvent {
  return {
    sequence: 2,
    eventId: EventId.makeUnsafe("project-deletion-failed"),
    aggregateKind: "project",
    aggregateId: projectId,
    occurredAt: "2026-11-28T00:00:00.000Z",
    commandId: null,
    causationEventId: null,
    correlationId: null,
    metadata: {},
    type: "project.deletion-failed",
    payload: { projectId, updatedAt: "2026-11-28T00:00:00.000Z" },
  } as OrchestrationEvent;
}

function makeApi(confirmed: boolean, found = owners) {
  return {
    dialogs: { confirm: vi.fn(async () => confirmed) },
    terminal: {
      projectRetainedShellOwners: vi.fn(async () => found),
      forgetProjectRetainedShellOwners: vi.fn(async () => ({ forgotten: 2 })),
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  nativeApi.current = null;
  claimDeletionToast(null);
});

describe("project removal held by a remote shell", () => {
  it("names the host, warns the shell may still run, and explains legacy records", () => {
    const message = forgetProjectRemoteShellConfirmMessage("api", owners);
    expect(message).toContain('Forget the remote shell on dev@box.example and remove "api"?');
    expect(message).toContain("A shell on dev@box.example may still be running.");
    expect(message).toContain("2 of them were started by an older bigbud version");
    expect(message).toContain("forgets the records holding one of its threads");
  });

  it("is an amber (non-fatal) notice that keeps the workspace", () => {
    expect(projectRemoteShellBlockedToast("api", owners)).toMatchObject({
      id: THREAD_DELETION_FAILED_TOAST_ID,
      type: "warning",
      title: '"api" was not removed',
    });
    expect(projectRemoteShellBlockedToast(undefined, owners).title).toBe(
      "Workspace was not removed",
    );
  });

  it("replaces the cascade's thread notice with the actionable toast when records hold it", async () => {
    const api = makeApi(true);
    nativeApi.current = api;
    const add = vi.spyOn(toastManager, "add");
    await offerForgetProjectRemoteShell({ projectId, projectName: "api" });
    expect(api.terminal.projectRetainedShellOwners).toHaveBeenCalledWith({ projectId });
    expect(add).toHaveBeenCalledWith(
      expect.objectContaining({
        id: THREAD_DELETION_FAILED_TOAST_ID,
        type: "warning",
        actionProps: expect.objectContaining({
          children: FORGET_PROJECT_REMOTE_SHELL_ACTION_LABEL,
        }),
      }),
    );
  });

  it("leaves the existing notice alone when nothing remote holds the project", async () => {
    nativeApi.current = makeApi(true, { ...owners, count: 0, threadCount: 0 });
    const add = vi.spyOn(toastManager, "add");
    await offerForgetProjectRemoteShell({ projectId, projectName: "api" });
    expect(add).not.toHaveBeenCalled();
  });

  it("does not take over a toast a newer failure now owns", async () => {
    let release!: (value: typeof owners) => void;
    const api = makeApi(true);
    api.terminal.projectRetainedShellOwners.mockReturnValueOnce(
      new Promise((resolve) => (release = resolve)),
    );
    nativeApi.current = api;
    const add = vi.spyOn(toastManager, "add");
    const offered = offerForgetProjectRemoteShell({ projectId, projectName: "api" });
    claimDeletionToast("thread:newer");
    release(owners);
    await offered;
    expect(add).not.toHaveBeenCalled();
  });

  it("offers recovery for each failed removal in a batch", async () => {
    const api = makeApi(true);
    nativeApi.current = api;
    notifyFailedProjectDeletions({ events: [projectDeletionFailed()], projectName: () => "api" });
    await vi.waitFor(() =>
      expect(api.terminal.projectRetainedShellOwners).toHaveBeenCalledWith({ projectId }),
    );
  });

  it("forgets only after confirmation, then retries the removal", async () => {
    const declined = makeApi(false);
    const retryRemove = vi.fn(async () => {});
    const input = { projectId, projectName: "api", owners, retryRemove };
    expect(await forgetProjectRemoteShellAndRemove({ api: declined as never, ...input })).toBe(
      false,
    );
    expect(declined.terminal.forgetProjectRetainedShellOwners).not.toHaveBeenCalled();
    expect(retryRemove).not.toHaveBeenCalled();

    const accepted = makeApi(true);
    expect(await forgetProjectRemoteShellAndRemove({ api: accepted as never, ...input })).toBe(
      true,
    );
    expect(accepted.dialogs.confirm).toHaveBeenCalledWith(
      forgetProjectRemoteShellConfirmMessage("api", owners),
    );
    expect(accepted.terminal.forgetProjectRetainedShellOwners).toHaveBeenCalledWith({ projectId });
    expect(retryRemove).toHaveBeenCalledOnce();
  });

  it("reports a failed Forget as an error and does not retry", async () => {
    const api = makeApi(true);
    api.terminal.forgetProjectRetainedShellOwners.mockRejectedValueOnce(
      new Error("Could not list this thread's terminals."),
    );
    const add = vi.spyOn(toastManager, "add");
    const retryRemove = vi.fn(async () => {});
    expect(
      await forgetProjectRemoteShellAndRemove({
        api: api as never,
        projectId,
        projectName: "api",
        owners,
        retryRemove,
      }),
    ).toBe(false);
    expect(retryRemove).not.toHaveBeenCalled();
    expect(add).toHaveBeenCalledWith(
      expect.objectContaining({ type: "error", title: "Could not forget the remote shell" }),
    );
  });
});
