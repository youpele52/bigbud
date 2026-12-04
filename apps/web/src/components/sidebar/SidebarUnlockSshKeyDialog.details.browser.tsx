import "../../index.css";

import { page, userEvent } from "vitest/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";

const mocks = vi.hoisted(() => ({
  api: { server: { listSshConfigHosts: vi.fn() } },
}));
vi.mock("../../rpc/nativeApi", () => ({ readNativeApi: () => mocks.api }));

import { resetSshConfigHostsCacheForTest } from "../remote/SshTargetLine.target";
import { SidebarUnlockSshKeyDialog } from "./SidebarUnlockSshKeyDialog";

const TARGET = "ssh:host=devbox.example&user=alice&port=2222&transport=direct-ssh";
// The value-free prompt text a current server sends; the key path is a structured detail.
const KEY_TEXT = "SSH key for this SSH host requires a passphrase. Enter it to unlock this target.";

describe("SidebarUnlockSshKeyDialog structured details", () => {
  beforeEach(() => {
    resetSshConfigHostsCacheForTest();
    mocks.api.server.listSshConfigHosts.mockResolvedValue({
      machineName: "laptop",
      sources: [],
      hosts: [],
    });
  });
  afterEach(async () => {
    await cleanup();
    document.body.innerHTML = "";
  });

  it("names the key from its details and keeps the specifics in a collapsed Details", async () => {
    await render(
      <SidebarUnlockSshKeyDialog
        open
        executionTargetId={TARGET}
        keyPath={KEY_TEXT}
        details={{ target: TARGET, keyPath: "/Users/alice/.ssh/devbox_ed25519" }}
        secret=""
        error={null}
        isSubmitting={false}
        onOpenChange={vi.fn()}
        onSecretChange={vi.fn()}
        onSubmit={vi.fn()}
      />,
    );
    await expect
      .element(page.getByRole("heading", { name: "Sign in to alice@devbox.example:2222" }))
      .toBeVisible();
    await expect
      .element(page.getByText("Unlock your key ~/.ssh/devbox_ed25519 to continue."))
      .toBeVisible();
    const disclosure = page.getByTestId("ssh-error-details");
    await expect.element(disclosure).toBeVisible();
    expect((disclosure.element() as HTMLDetailsElement).open).toBe(false);
    await expect.element(page.getByText("/Users/alice/.ssh/devbox_ed25519")).not.toBeVisible();
    await userEvent.click(page.getByText("Details", { exact: true }));
    expect((disclosure.element() as HTMLDetailsElement).open).toBe(true);
    const key = page.getByText("/Users/alice/.ssh/devbox_ed25519");
    await expect.element(key).toBeVisible();
    await expect.element(key).toHaveClass(/font-mono/u);
    await expect.element(key).toHaveClass(/text-xs/u);
    await expect.element(page.getByRole("button", { name: "Copy details" })).toBeVisible();
    expect(document.body.textContent).not.toContain("ssh:host=");
  });

  it("generic copy when only a value-free text names the key, and no empty Details", async () => {
    await render(
      <SidebarUnlockSshKeyDialog
        open
        executionTargetId={null}
        keyPath={KEY_TEXT}
        secret=""
        error={null}
        isSubmitting={false}
        onOpenChange={vi.fn()}
        onSecretChange={vi.fn()}
        onSubmit={vi.fn()}
      />,
    );
    await expect.element(page.getByText("Unlock your SSH key to continue.")).toBeVisible();
    expect(page.getByTestId("ssh-error-details").query()).toBeNull();
  });
});
