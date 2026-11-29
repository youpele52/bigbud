import "../../../index.css";

import { page, userEvent } from "vitest/browser";
import { afterEach, expect, it } from "vitest";
import { cleanup, render } from "vitest-browser-react";

import { useThreadNoticeDismissalStore } from "../../../stores/ui/threadNoticeDismissal.store";
import { SshErrorDetailsDialog } from "../../remote/SshErrorDetailsDialog";
import { useSshErrorDetailsDialogStore } from "../../remote/SshErrorDetailsDialog.store";
import { ThreadErrorBanner } from "./ThreadErrorBanner";
import { recordThreadErrorSshDetails } from "./ThreadErrorBanner.sshDetails.store";

const RAW = "Permission denied (publickey,password).";

afterEach(async () => {
  useSshErrorDetailsDialogStore.setState({ content: null });
  await cleanup();
  document.body.innerHTML = "";
  useThreadNoticeDismissalStore.setState({ dismissed: new Set() });
  useSshErrorDetailsDialogStore.setState({ content: null });
});

it("shows a neutral headline and OpenSSH's output only under a collapsed Details", async () => {
  await render(
    <ThreadErrorBanner threadId="ssh-details" error={`Provider session failed: ${RAW}`} />,
  );
  await expect.element(page.getByText("Provider session failed.")).toBeVisible();
  const disclosure = page.getByTestId("ssh-error-details");
  expect((disclosure.element() as HTMLDetailsElement).open).toBe(false);
  await expect.element(page.getByText(RAW)).not.toBeVisible();
  await userEvent.click(page.getByText("Details", { exact: true }));
  await expect.element(page.getByText(RAW)).toBeVisible();
  await expect.element(page.getByText(RAW)).toHaveClass(/font-mono/u);
});

it("shows the server's structured details recorded for a refused send", async () => {
  const message = "The SSH connection failed. Open Details for the SSH output.";
  recordThreadErrorSshDetails(
    "ssh-structured",
    message,
    Object.assign(new Error(message), {
      ssh: { reason: "failed", details: { raw: "kex_exchange_identification: read: reset" } },
    }),
  );
  await render(<ThreadErrorBanner threadId="ssh-structured" error={message} />);
  await expect.element(page.getByText(message)).toBeVisible();
  await userEvent.click(page.getByText("Details", { exact: true }));
  await expect.element(page.getByText("kex_exchange_identification: read: reset")).toBeVisible();
});

it("opens the same Details from a toast's Show details", async () => {
  await render(<SshErrorDetailsDialog />);
  useSshErrorDetailsDialogStore.getState().show({
    title: "Remote project unavailable",
    message: "Can't reach devbox. Check your VPN or network connection, then retry.",
    details: {
      target: "ssh:host=devbox&user=root",
      raw: "ssh: connect to host devbox port 22: Connection refused",
    },
  });
  await expect
    .element(page.getByRole("heading", { name: "Remote project unavailable" }))
    .toBeVisible();
  const disclosure = page.getByTestId("ssh-error-details");
  expect((disclosure.element() as HTMLDetailsElement).open).toBe(true);
  await expect.element(page.getByText("root@devbox")).toBeVisible();
  await expect
    .element(page.getByText("ssh: connect to host devbox port 22: Connection refused"))
    .toBeVisible();
});
