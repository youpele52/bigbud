import "../../index.css";

import type { SshErrorDetails } from "@bigbud/contracts/server/server.sshErrorDetails";
import type { SshProxyApprovalChallenge } from "@bigbud/contracts/server/server.sshProxyApproval";
import { page, userEvent } from "vitest/browser";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";

import { SidebarUnlockSshKeyDialog } from "../sidebar/SidebarUnlockSshKeyDialog";
import { SshProxyCommandApprovalDialog } from "./SshProxyCommandApprovalDialog";
import { describeSshTarget } from "./SshTargetLine.logic";

const DIGEST = "5c".repeat(32);
const proxyChallenge = (changed: boolean) =>
  ({
    challengeId: "rust-owner-proxy:abc",
    kind: "proxy-command",
    commandText: "/opt/tools/connect devbox.example.test 22",
    executablePath: "/opt/tools/connect",
    executableSha256: DIGEST,
    changed,
  }) as SshProxyApprovalChallenge;
const promptLabel = (changed: boolean) =>
  `SSH command approval is required: ${JSON.stringify(proxyChallenge(changed))}`;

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
      .toMatchTextContent("ops@devbox.example.test:2222");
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

describe("SshProxyCommandApprovalDialog Details", () => {
  const TARGET = "ssh:host=devbox.example.test&user=ops&port=2222&auth=ssh-key";
  const renderDetails = (details: SshErrorDetails) =>
    render(
      <SshProxyCommandApprovalDialog
        open
        target={describeSshTarget(TARGET)}
        challenge={proxyChallenge(false)}
        details={details}
        executionTargetId={TARGET}
        error={null}
        isSubmitting={false}
        onOpenChange={vi.fn()}
        onApprove={vi.fn()}
      />,
    );
  afterEach(async () => {
    await cleanup();
    document.body.innerHTML = "";
  });

  it("shows no Details that would only repeat the target in the header", async () => {
    await renderDetails({ target: TARGET });
    await expect.element(page.getByText("Allow this ProxyCommand?")).toBeVisible();
    expect(document.querySelector('[data-testid="ssh-error-details"]')).toBeNull();
  });

  it("keeps Details with the target and SSH output when there is output", async () => {
    await renderDetails({ target: TARGET, raw: "proxy helper exited with status 1" });
    await expect.element(page.getByTestId("ssh-error-details")).toBeVisible();
    await userEvent.click(page.getByText("Details", { exact: true }));
    await expect.element(page.getByText("Target", { exact: true })).toBeVisible();
    await expect.element(page.getByText("SSH output", { exact: true })).toBeVisible();
    await expect.element(page.getByText("proxy helper exited with status 1")).toBeVisible();
  });
});
