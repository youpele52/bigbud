import { afterEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import {
  mountHarness,
  resetApi,
  setApi,
  type CreateProject,
} from "./SidebarRemoteWorkspaceDialog.browser.support";

const challenge = {
  challengeId: "approval-1",
  host: "box (192.0.2.1)",
  keyType: "ED25519",
  fingerprint: "SHA256:abc123",
};
const unknownHost = new Error(`SSH host trust is required: ${JSON.stringify(challenge)}`);
const passwordRequired = new Error(
  "SSH password is required for box. Re-enter it before using this target.",
);

function configure(overrides: Partial<Parameters<typeof setApi>[0]>) {
  setApi({
    show: vi.fn(),
    verifyExecutionTarget: vi.fn(),
    getProjectWorktreePaths: vi.fn(),
    dispatchCommand: vi.fn(),
    ...overrides,
  });
}

async function openAdd() {
  await page.getByRole("button", { name: "Open add dialog" }).click();
  await page
    .getByRole("group", { name: "Connection source" })
    .getByRole("button", { name: "Enter manually" })
    .click();
  await page.getByLabelText("Host or IP").fill("box");
  await page.getByLabelText("Remote workspace path").fill("/srv/app");
}

describe("remote workspace host trust", () => {
  afterEach(resetApi);

  it("reuses the secret dialog to show a fingerprint, then continues verification and saves", async () => {
    const createProject = vi.fn<CreateProject>().mockResolvedValue({ ok: true });
    const trustSshHost = vi.fn().mockResolvedValue({ message: "Trusted" });
    configure({
      trustSshHost,
      verifyExecutionTarget: vi
        .fn()
        .mockRejectedValueOnce(unknownHost)
        .mockResolvedValue({ message: "Connected" }),
    });
    await using _ = await mountHarness(createProject);
    await openAdd();
    await page.getByRole("button", { name: "Add remote workspace" }).click();
    await expect.element(page.getByRole("heading", { name: "Trust box?" })).toBeVisible();
    await expect.element(page.getByText(challenge.fingerprint)).toBeVisible();
    await expect.element(page.getByText(challenge.host, { exact: true })).toBeVisible();
    await expect.element(page.getByLabelText("Key passphrase")).not.toBeInTheDocument();
    expect(trustSshHost).not.toHaveBeenCalled();
    await page.getByRole("button", { name: "Trust and connect" }).click();
    await vi.waitFor(() => expect(createProject).toHaveBeenCalledOnce());
    expect(trustSshHost).toHaveBeenCalledWith({
      executionTargetId: "ssh:host=box&auth=ssh-key&transport=direct-ssh",
      challengeId: challenge.challengeId,
    });
  });

  it("does not trust or save when host confirmation is canceled", async () => {
    const createProject = vi.fn<CreateProject>();
    const trustSshHost = vi.fn();
    configure({ trustSshHost, verifyExecutionTarget: vi.fn().mockRejectedValue(unknownHost) });
    await using _ = await mountHarness(createProject);
    await openAdd();
    await page.getByRole("button", { name: "Add remote workspace" }).click();
    const dialog = page
      .getByRole("dialog")
      .filter({ has: page.getByRole("heading", { name: "Trust box?" }) });
    await dialog.getByRole("button", { name: "Cancel" }).click();
    expect(trustSshHost).not.toHaveBeenCalled();
    expect(createProject).not.toHaveBeenCalled();
  });

  it("preserves the folder-browsing continuation through trust and the SSH login prompts", async () => {
    const listRemoteFolders = vi
      .fn()
      .mockRejectedValueOnce(unknownHost)
      .mockRejectedValueOnce(passwordRequired)
      .mockResolvedValue({
        path: "/home/dev",
        homePath: "/home/dev",
        folders: [{ name: "notes", isGitRepo: false }],
        truncated: false,
      });
    // U26: a keyboard-interactive server asks a password, then a one-time code.
    const prompt = (round: number, text: string) => ({
      status: "prompt",
      prompt: {
        round,
        name: "",
        instruction: "",
        prompt: text,
        echo: false,
        attemptsRemaining: 3,
        answerDeadlineMs: 120_000,
      },
    });
    const sshKeyboardInteractive = vi
      .fn()
      .mockResolvedValueOnce(prompt(1, "(dev@box) Password:"))
      .mockResolvedValueOnce(prompt(2, "(dev@box) Verification code:"))
      .mockResolvedValueOnce({ status: "unlocked", message: "SSH login accepted." });
    const unlockSshPassword = vi.fn();
    configure({
      listRemoteFolders,
      trustSshHost: vi.fn().mockResolvedValue({ message: "Trusted" }),
      unlockSshPassword,
      sshKeyboardInteractive,
    });
    await using _ = await mountHarness();
    await openAdd();
    await page.getByRole("button", { name: "Browse" }).click();
    await page.getByRole("button", { name: "Trust and connect" }).click();
    await expect.element(page.getByRole("heading", { name: "Sign in to box" })).toBeVisible();
    await page.getByLabelText("Password", { exact: true }).fill("secret");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    // A second prompt is step 2; its total is unknown until a login was refused.
    await expect
      .element(page.getByRole("heading", { name: "Sign in to box · Step 2" }))
      .toBeVisible();
    await page.getByLabelText("(dev@box) Verification code:").fill("123456");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect.element(page.getByRole("button", { name: /notes/u })).toBeVisible();
    expect(sshKeyboardInteractive.mock.calls.map(([input]) => input.action)).toEqual([
      "begin",
      "answer",
      "answer",
    ]);
    expect(sshKeyboardInteractive.mock.calls[2]?.[0]).toMatchObject({ round: 2, answer: "123456" });
    expect(unlockSshPassword).not.toHaveBeenCalled();
    expect(listRemoteFolders).toHaveBeenCalledTimes(3);
  });
});
