import { afterEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import {
  mountHarness,
  resetApi,
  setApi,
  type CreateProject,
} from "./SidebarRemoteWorkspaceDialog.browser.support";

// U27: a jump route asks for each server's first use in route order.
const leg = (jumpLeg: number, host: string, fingerprint: string) =>
  new Error(
    `SSH host trust is required: ${JSON.stringify({
      challengeId: `rust-owner:leg-${jumpLeg}`,
      host,
      keyType: "ssh-ed25519",
      fingerprint,
      jumpLeg,
      jumpLegs: 3,
    })}`,
  );

describe("remote workspace jump route host trust", () => {
  afterEach(resetApi);

  it("names each jump host and then the destination before saving", async () => {
    const createProject = vi.fn<CreateProject>().mockResolvedValue({ ok: true });
    const trustSshHost = vi.fn().mockResolvedValue({ message: "Trusted" });
    setApi({
      show: vi.fn(),
      getProjectWorktreePaths: vi.fn(),
      dispatchCommand: vi.fn(),
      trustSshHost,
      verifyExecutionTarget: vi
        .fn()
        .mockRejectedValueOnce(leg(1, "[edge.example.test]:22", "SHA256:edge"))
        .mockRejectedValueOnce(leg(2, "[inner.example.test]:2222", "SHA256:inner"))
        .mockRejectedValueOnce(leg(3, "[box.example.test]:22", "SHA256:box"))
        .mockResolvedValue({ message: "Connected" }),
    });
    await using _ = await mountHarness(createProject);
    await page.getByRole("button", { name: "Open add dialog" }).click();
    await page
      .getByRole("group", { name: "Connection source" })
      .getByRole("button", { name: "Enter manually" })
      .click();
    await page.getByLabelText("Host or IP").fill("box");
    await page.getByLabelText("Remote workspace path").fill("/srv/app");
    await page.getByRole("button", { name: "Add remote workspace" }).click();
    // Every leg keeps the destination's title; a jump leg names its own server.
    for (const [line, fingerprint] of [
      ["Jump host 1 of 2 · edge.example.test", "SHA256:edge"],
      ["Jump host 2 of 2 · inner.example.test:2222", "SHA256:inner"],
      ["via 2 jump hosts", "SHA256:box"],
    ] as const) {
      await expect.element(page.getByRole("heading", { name: "Trust box?" })).toBeVisible();
      await expect.element(page.getByText(line, { exact: true })).toBeVisible();
      await expect.element(page.getByText(fingerprint, { exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Trust and connect" }).click();
    }
    await vi.waitFor(() => expect(createProject).toHaveBeenCalledOnce());
    expect(trustSshHost.mock.calls.map(([input]) => input.challengeId)).toEqual([
      "rust-owner:leg-1",
      "rust-owner:leg-2",
      "rust-owner:leg-3",
    ]);
  });
});
