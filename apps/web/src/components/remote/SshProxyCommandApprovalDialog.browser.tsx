import "../../index.css";

import { page } from "vitest/browser";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";

import { SidebarUnlockSshKeyDialog } from "../sidebar/SidebarUnlockSshKeyDialog";

const DIGEST = "5c".repeat(32);
const promptLabel = (changed: boolean) =>
  `SSH command approval is required: ${JSON.stringify({
    challengeId: "rust-owner-proxy:abc",
    kind: "proxy-command",
    commandText: "/opt/tools/connect devbox.example.test 22",
    executablePath: "/opt/tools/connect",
    executableSha256: DIGEST,
    changed,
  })}`;

function setup(changed = false) {
  const onSubmit = vi.fn();
  const onOpenChange = vi.fn();
  render(
    <SidebarUnlockSshKeyDialog
      open
      executionTargetId="ssh:host=devbox.example.test&user=ops&port=2222&auth=ssh-key"
      keyPath={promptLabel(changed)}
      secret=""
      error={null}
      isSubmitting={false}
      onOpenChange={onOpenChange}
      onSecretChange={vi.fn()}
      onSubmit={onSubmit}
    />,
  );
  return { onSubmit, onOpenChange };
}

describe("SshProxyCommandApprovalDialog", () => {
  afterEach(async () => {
    await cleanup();
    document.body.innerHTML = "";
  });

  it("shows the exact command, executable and digest and approves without a secret", async () => {
    const { onSubmit, onOpenChange } = setup();
    await expect.element(page.getByText("Allow this ProxyCommand?")).toBeVisible();
    await expect
      .element(page.getByTestId("ssh-target-line"))
      .toHaveTextContent("ops@devbox.example.test:2222");
    await expect.element(page.getByText("/opt/tools/connect devbox.example.test 22")).toBeVisible();
    await expect.element(page.getByText("/opt/tools/connect", { exact: true })).toBeVisible();
    await expect.element(page.getByText(DIGEST)).toBeVisible();
    await expect.element(page.getByRole("textbox")).not.toBeInTheDocument();
    await page.getByRole("button", { name: "Approve and connect" }).click();
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("cancels without approving and names a changed executable", async () => {
    const { onSubmit, onOpenChange } = setup(true);
    await expect.element(page.getByText("ProxyCommand changed. Allow it again?")).toBeVisible();
    await page.getByRole("button", { name: "Cancel" }).click();
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
