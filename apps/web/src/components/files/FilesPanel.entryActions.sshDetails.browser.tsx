import "../../index.css";

import { beforeEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

const mocks = vi.hoisted(() => ({
  entryActions: vi.fn(),
  writeFile: vi.fn(),
  deleteEntry: vi.fn(),
  addToast: vi.fn(),
}));
vi.mock("../../rpc/nativeApi", () => ({
  readNativeApi: () => ({
    projects: {
      entryActions: mocks.entryActions,
      writeFile: mocks.writeFile,
      deleteEntry: mocks.deleteEntry,
    },
  }),
}));
vi.mock("../ui/toast", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../ui/toast")>()),
  toastManager: { add: mocks.addToast, close: vi.fn() },
}));

import { useSshErrorDetailsDialogStore } from "../remote/SshErrorDetailsDialog.store";
import { useFilesPanelEntryActionsUi } from "./FilesPanel.entryActions";

const TARGET = "ssh:host=devbox&user=root";
const RAW = "ssh: connect to host devbox port 22: Connection refused";
const sshFailure = (message: string) =>
  Object.assign(new Error(message), { ssh: { reason: "failed", details: { raw: RAW } } });

function Harness() {
  const ui = useFilesPanelEntryActionsUi({
    workspaceRoot: "/srv/project",
    executionTargetId: TARGET,
    expandedDirectories: {},
    loadDirectory: () => undefined,
    onOpenFile: () => undefined,
    resolvedTheme: "dark",
  });
  return (
    <div className="w-96">
      {ui.headerActions}
      {ui.pendingEntrySlot?.render(0)}
      <button
        type="button"
        onClick={() => ui.contextMenuDelete.onDelete({ relativePath: "README.md", kind: "file" })}
      >
        Request delete
      </button>
      {ui.deleteDialog}
    </div>
  );
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.entryActions.mockResolvedValue({
    createFile: { allowed: true },
    createFolder: { allowed: true },
    delete: { allowed: true, permanent: false },
  });
  useSshErrorDetailsDialogStore.setState({ content: null });
});

it("shows a failed create's SSH output under the inline error's Details", async () => {
  mocks.writeFile.mockRejectedValue(sshFailure("The SSH connection failed."));
  await render(<Harness />);
  await page.getByRole("button", { name: "New file or folder" }).click();
  await page.getByRole("menuitem", { name: "New file" }).click();
  await page.getByRole("textbox", { name: "New file name" }).fill("notes.md");
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByRole("alert")).toMatchTextContent("The SSH connection failed.");
  await userEvent.click(page.getByText("Details", { exact: true }));
  await expect.element(page.getByText(RAW)).toBeVisible();
});

it("puts a failed delete's SSH output behind the toast's Show details", async () => {
  mocks.deleteEntry.mockRejectedValue(sshFailure("The SSH connection failed."));
  await render(<Harness />);
  await page.getByRole("button", { name: "Request delete" }).click();
  // Remote deletes are always permanent.
  await page.getByRole("button", { name: "Delete permanently" }).click();
  await vi.waitFor(() => expect(mocks.addToast).toHaveBeenCalledTimes(1));
  const toast = mocks.addToast.mock.calls[0]![0];
  expect(toast).toMatchObject({ type: "error", title: "Couldn't delete" });
  expect(toast.data.secondaryAction.label).toBe("Show details");
  toast.data.secondaryAction.onClick();
  expect(useSshErrorDetailsDialogStore.getState().content).toMatchObject({
    title: "Couldn't delete",
    details: { raw: RAW },
    executionTargetId: TARGET,
  });
});
