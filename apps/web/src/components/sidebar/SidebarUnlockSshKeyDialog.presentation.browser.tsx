import "../../index.css";

import { page } from "vitest/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";

const mocks = vi.hoisted(() => ({
  api: { server: { listSshConfigHosts: vi.fn() } },
}));
vi.mock("../../rpc/nativeApi", () => ({ readNativeApi: () => mocks.api }));

import { resetSshConfigHostsCacheForTest } from "../remote/SshTargetLine.target";
import { SidebarUnlockSshKeyDialog } from "./SidebarUnlockSshKeyDialog";

const LONG_ERROR = `The SSH key could not be unlocked: ${"x".repeat(240)}`;
const ALIAS_TARGET = "ssh:host=dev-1&auth=ssh-key&transport=direct-ssh";

function renderDialog(props: { keyPath: string; error?: string | null; target?: string }) {
  return render(
    <SidebarUnlockSshKeyDialog
      open
      executionTargetId={props.target ?? ALIAS_TARGET}
      keyPath={props.keyPath}
      secret=""
      error={props.error ?? null}
      isSubmitting={false}
      onOpenChange={vi.fn()}
      onSecretChange={vi.fn()}
      onSubmit={vi.fn()}
    />,
  );
}

describe("SidebarUnlockSshKeyDialog presentation", () => {
  beforeEach(() => {
    resetSshConfigHostsCacheForTest();
    mocks.api.server.listSshConfigHosts.mockResolvedValue({
      machineName: "laptop",
      sources: [],
      hosts: [
        {
          alias: "dev-1",
          sourcePath: "~/.ssh/config",
          line: 1,
          hostName: "159.195.252.150",
          user: "root",
          port: "22",
          route: "direct",
        },
      ],
    });
  });
  afterEach(async () => {
    await cleanup();
    document.body.innerHTML = "";
  });

  it("asks to sign in to the alias, names its address and the key under the home folder", async () => {
    renderDialog({ keyPath: "/Users/me/.ssh/open_stack" });
    await expect.element(page.getByRole("heading", { name: "Sign in to dev-1" })).toBeVisible();
    const line = page.getByTestId("ssh-target-line");
    await expect.element(line).toMatchTextContent("dev-1");
    await expect.element(line).toMatchTextContent("root@159.195.252.150");
    await expect
      .element(page.getByText("Unlock your key ~/.ssh/open_stack to continue."))
      .toBeVisible();
    await expect.element(page.getByText("~/.ssh/open_stack")).toHaveClass(/font-mono/u);
    await expect
      .element(page.getByText("(used for this connection only, never saved)"))
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: "Sign in" })).toBeDisabled();
    expect(page.getByRole("alert").query()).toBeNull();
    expect(document.body.textContent).not.toContain("ssh:");
  });

  it("words a refused passphrase and an unreachable host without internal ids", async () => {
    const screen = await renderDialog({
      keyPath: "~/.ssh/id",
      error: "Incorrect passphrase for this SSH key.",
    });
    await expect.element(page.getByRole("alert")).toMatchTextContent("Wrong passphrase.");
    await screen.rerender(
      <SidebarUnlockSshKeyDialog
        open
        executionTargetId={ALIAS_TARGET}
        keyPath="~/.ssh/id"
        secret=""
        error="The SSH connection failed. Check that the configured host and port are reachable."
        isSubmitting={false}
        onOpenChange={vi.fn()}
        onSecretChange={vi.fn()}
        onSubmit={vi.fn()}
      />,
    );
    await expect
      .element(page.getByRole("alert"))
      .toMatchTextContent(
        "Can't reach dev-1 (159.195.252.150). Check your VPN or network connection, then retry.",
      );
  });

  it("labels the passphrase with the shared Label and wraps a long error without clipping", async () => {
    renderDialog({ keyPath: "/Users/me/.ssh/id_ed25519", error: LONG_ERROR });
    const input = page.getByLabelText("Key passphrase");
    await expect.element(input).toBeVisible();
    const label = document.querySelector<HTMLElement>(
      'label[for="remote-workspace-key-passphrase"]',
    )!;
    expect(label.dataset.slot).toBe("label");
    expect(getComputedStyle(label).fontSize).toBe("12px");
    const alert = page.getByRole("alert").element() as HTMLElement;
    expect(alert.scrollWidth).toBeLessThanOrEqual(alert.clientWidth);
    expect(alert.getBoundingClientRect().right).toBeLessThanOrEqual(
      input.element().getBoundingClientRect().right + 1,
    );
  });

  it("shows host trust as its own step with the target and a wrapping fingerprint", async () => {
    const fingerprint = `SHA256:${"A".repeat(43)}`;
    renderDialog({
      target: "ssh:host=devbox.example.test&user=ops&port=2222&auth=ssh-key",
      keyPath: `SSH host trust is required: ${JSON.stringify({
        challengeId: "rust-owner:abc",
        host: "[devbox.example.test]:2222",
        keyType: "ssh-ed25519",
        fingerprint,
      })}`,
    });
    await expect
      .element(page.getByRole("heading", { name: "Trust ops@devbox.example.test:2222?" }))
      .toBeVisible();
    await expect
      .element(page.getByTestId("ssh-target-line"))
      .toMatchTextContent("ops@devbox.example.test:2222");
    await expect.element(page.getByRole("button", { name: "Trust and connect" })).toBeEnabled();
    expect(page.getByText("(used for this connection only, never saved)").query()).toBeNull();
    const value = page.getByText(fingerprint);
    await expect.element(value).toBeVisible();
    const element = value.element() as HTMLElement;
    expect(element.className).toContain("font-mono");
    expect(element.scrollWidth).toBeLessThanOrEqual(element.clientWidth);
  });
});
