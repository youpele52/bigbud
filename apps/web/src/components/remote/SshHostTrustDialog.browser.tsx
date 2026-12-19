import "../../index.css";

import type { SshErrorDetails } from "@bigbud/contracts/server/server.sshErrorDetails";
import type { SshHostTrustChallenge } from "@bigbud/contracts/server/server.sshHostTrust";
import { page, userEvent } from "vitest/browser";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";

import { SshHostTrustDialog } from "./SshHostTrustDialog";
import { describeSshTarget } from "./SshTargetLine.logic";

const TARGET = "ssh:host=1.2.3.4&user=deck&port=2222";
// A direct target's challenge names the execution target id itself as its host.
const challenge = {
  challengeId: "rust-owner:abc",
  host: TARGET,
  keyType: "ssh-ed25519",
  fingerprint: "SHA256:fixturefingerprint",
} as SshHostTrustChallenge;

async function setup(details: SshErrorDetails) {
  await render(
    <SshHostTrustDialog
      open
      executionTargetId={TARGET}
      target={describeSshTarget(TARGET)}
      challenge={challenge}
      details={details}
      error={null}
      isSubmitting={false}
      onOpenChange={vi.fn()}
      onTrust={vi.fn()}
    />,
  );
  await expect.element(page.getByText("SHA256:fixturefingerprint")).toBeVisible();
}

describe("SshHostTrustDialog", () => {
  afterEach(async () => {
    await cleanup();
    document.body.innerHTML = "";
  });

  it("names a direct target readably and shows no Details that only repeat it", async () => {
    await setup({ target: TARGET });
    await expect
      .element(page.getByTestId("ssh-target-line"))
      .toMatchTextContent("deck@1.2.3.4:2222");
    const header = page.getByRole("heading").element().parentElement!;
    expect(header.textContent).not.toContain("ssh:");
    expect(document.querySelector('[data-testid="ssh-error-details"]')).toBeNull();
    expect(document.body.textContent).not.toContain("ssh:");
  });

  it("keeps Details with the target and SSH output when there is output", async () => {
    await setup({ target: TARGET, raw: "Host key verification pending." });
    const header = page.getByRole("heading").element().parentElement!;
    expect(header.textContent).not.toContain("ssh:");
    await expect.element(page.getByTestId("ssh-error-details")).toBeVisible();
    await userEvent.click(page.getByText("Details", { exact: true }));
    await expect.element(page.getByText("Target", { exact: true })).toBeVisible();
    await expect.element(page.getByText("SSH output", { exact: true })).toBeVisible();
    await expect.element(page.getByText("Host key verification pending.")).toBeVisible();
  });
});
