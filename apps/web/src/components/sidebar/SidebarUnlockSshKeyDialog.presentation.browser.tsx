import "../../index.css";

import { page } from "vitest/browser";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";

import { SidebarUnlockSshKeyDialog } from "./SidebarUnlockSshKeyDialog";

const LONG_ERROR = `The SSH key could not be unlocked: ${"x".repeat(240)}`;

describe("SidebarUnlockSshKeyDialog presentation", () => {
  afterEach(async () => {
    await cleanup();
  });

  it("labels the passphrase with the shared Label and wraps a long error without clipping", async () => {
    render(
      <SidebarUnlockSshKeyDialog
        open
        keyPath="/Users/me/.ssh/id_ed25519"
        description="Enter the passphrase."
        secret=""
        error={LONG_ERROR}
        isSubmitting={false}
        onOpenChange={vi.fn()}
        onSecretChange={vi.fn()}
        onSubmit={vi.fn()}
      />,
    );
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

  it("shows host-trust fingerprints in monospace that wraps inside the dialog", async () => {
    const fingerprint = `SHA256:${"A".repeat(43)}`;
    render(
      <SidebarUnlockSshKeyDialog
        open
        keyPath={`SSH host trust is required: ${JSON.stringify({
          challengeId: "rust-owner:abc",
          host: "devbox.example.test",
          keyType: "ssh-ed25519",
          fingerprint,
        })}`}
        description="unused"
        secret=""
        error={null}
        isSubmitting={false}
        onOpenChange={vi.fn()}
        onSecretChange={vi.fn()}
        onSubmit={vi.fn()}
      />,
    );
    const value = page.getByText(fingerprint);
    await expect.element(value).toBeVisible();
    const element = value.element() as HTMLElement;
    expect(element.className).toContain("font-mono");
    expect(element.scrollWidth).toBeLessThanOrEqual(element.clientWidth);
  });
});
