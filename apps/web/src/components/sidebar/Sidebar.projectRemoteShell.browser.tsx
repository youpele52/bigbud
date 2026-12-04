import "~/index.css";
import { ProjectId } from "@bigbud/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

const nativeApi = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("~/rpc/nativeApi", () => ({ readNativeApi: () => nativeApi.current }));
vi.mock("@tanstack/react-router", () => ({ useParams: () => null }));

import { ToastProvider, toastManager } from "~/components/ui/toast";
import {
  FORGET_PROJECT_REMOTE_SHELL_ACTION_LABEL,
  forgetProjectRemoteShellConfirmMessage,
  offerForgetProjectRemoteShell,
} from "~/lib/projectDeletionRemoteShell";

const projectId = ProjectId.makeUnsafe("remote-workspace");
const owners = { hosts: ["dev@box.example"], count: 1, legacyCount: 1, threadCount: 1 };

afterEach(() => {
  toastManager.close();
  nativeApi.current = null;
});

it("turns a blocked workspace removal into an amber toast whose action opens the confirm", async () => {
  const api = {
    dialogs: { confirm: vi.fn(async () => true) },
    terminal: {
      projectRetainedShellOwners: vi.fn(async () => owners),
      forgetProjectRetainedShellOwners: vi.fn(async () => ({ forgotten: 1 })),
    },
  };
  nativeApi.current = api;
  const retryRemove = vi.fn(async () => {});
  const screen = await render(<ToastProvider>{null}</ToastProvider>);
  try {
    await offerForgetProjectRemoteShell({ projectId, projectName: "api", retryRemove });
    await expect.element(screen.getByText('"api" was not removed')).toBeVisible();
    await expect.element(screen.getByText(/A remote shell on dev@box\.example/)).toBeVisible();
    const card = document.querySelector<HTMLElement>('[data-slot="toast-popup"]')!;
    expect(card.className).toContain("border-l-warning");

    await screen.getByRole("button", { name: FORGET_PROJECT_REMOTE_SHELL_ACTION_LABEL }).click();
    await vi.waitFor(() => expect(retryRemove).toHaveBeenCalledOnce());
    expect(api.dialogs.confirm).toHaveBeenCalledWith(
      forgetProjectRemoteShellConfirmMessage("api", owners),
    );
    expect(api.terminal.forgetProjectRetainedShellOwners).toHaveBeenCalledWith({ projectId });
  } finally {
    await screen.unmount();
  }
});

it("keeps everything when the person declines the confirm", async () => {
  const api = {
    dialogs: { confirm: vi.fn(async () => false) },
    terminal: {
      projectRetainedShellOwners: vi.fn(async () => owners),
      forgetProjectRetainedShellOwners: vi.fn(async () => ({ forgotten: 1 })),
    },
  };
  nativeApi.current = api;
  const retryRemove = vi.fn(async () => {});
  const screen = await render(<ToastProvider>{null}</ToastProvider>);
  try {
    await offerForgetProjectRemoteShell({ projectId, projectName: "api", retryRemove });
    await screen.getByRole("button", { name: FORGET_PROJECT_REMOTE_SHELL_ACTION_LABEL }).click();
    await vi.waitFor(() => expect(api.dialogs.confirm).toHaveBeenCalledOnce());
    expect(api.terminal.forgetProjectRetainedShellOwners).not.toHaveBeenCalled();
    expect(retryRemove).not.toHaveBeenCalled();
  } finally {
    await screen.unmount();
  }
});
