import "../../index.css";

import { page } from "vitest/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";

const mocks = vi.hoisted(() => ({
  api: { server: { sshKeyboardInteractive: vi.fn() } },
}));
vi.mock("../../rpc/nativeApi", () => ({ readNativeApi: () => mocks.api }));

import { SshKeyboardInteractiveDialog } from "./SshKeyboardInteractiveDialog";

const SSH = "ssh:host=vm&user=bbcred&port=42998&auth=password";
const prompt = (round: number, text: string, echo: boolean, attemptsRemaining = 3) => ({
  status: "prompt" as const,
  prompt: {
    round,
    name: round === 2 ? "Second factor" : "",
    instruction: round === 2 ? "Use the code from your token." : "",
    prompt: text,
    echo,
    attemptsRemaining,
    answerDeadlineMs: 120_000,
  },
});
const rejected = Object.assign(new Error(`The SSH login for ${SSH} was not accepted.`), {
  reason: "rejected",
});

function setup() {
  const onUnlocked = vi.fn(async () => undefined);
  const onClose = vi.fn();
  return {
    onUnlocked,
    onClose,
    screen: render(
      <SshKeyboardInteractiveDialog
        open
        executionTargetId={SSH}
        label={SSH}
        externalError={null}
        onClose={onClose}
        onUnlocked={onUnlocked}
      />,
    ),
  };
}

describe("SshKeyboardInteractiveDialog", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(async () => {
    await cleanup();
    document.body.innerHTML = "";
  });

  it("relays each server prompt, restarts after a rejection and unlocks once", async () => {
    mocks.api.server.sshKeyboardInteractive
      .mockResolvedValueOnce(prompt(1, "(bbcred@vm) Password:", false))
      .mockResolvedValueOnce(prompt(2, "(bbcred@vm) Verification code:", true))
      .mockRejectedValueOnce(rejected)
      .mockResolvedValueOnce(prompt(1, "(bbcred@vm) Password:", false, 2))
      .mockResolvedValueOnce(prompt(2, "(bbcred@vm) Verification code:", true, 2))
      .mockResolvedValueOnce({ status: "unlocked", message: "SSH login accepted." });
    const { onUnlocked } = setup();

    const password = page.getByLabelText("(bbcred@vm) Password:");
    await expect.element(password).toHaveAttribute("type", "password");
    await expect.element(page.getByText("Prompt 1. 3 attempts left.")).toBeVisible();
    await password.fill("pw");
    await page.getByRole("button", { name: "Continue" }).click();

    // The second prompt carries the server's name, instruction and echo flag.
    const code = page.getByLabelText("(bbcred@vm) Verification code:");
    await expect.element(code).toHaveAttribute("type", "text");
    await expect.element(page.getByText("Second factor")).toBeVisible();
    await expect.element(page.getByText("Use the code from your token.")).toBeVisible();
    await expect.element(code).toHaveValue("");
    await code.fill("000000");
    await page.getByRole("button", { name: "Continue" }).click();

    // A refused login shows why and begins a new one with one attempt fewer.
    await expect.element(page.getByRole("alert")).toHaveTextContent("was not accepted");
    await expect.element(page.getByText("Prompt 1. 2 attempts left.")).toBeVisible();
    await page.getByLabelText("(bbcred@vm) Password:").fill("pw");
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByLabelText("(bbcred@vm) Verification code:").fill("123456");
    await page.getByRole("button", { name: "Continue" }).click();

    await vi.waitFor(() => expect(onUnlocked).toHaveBeenCalledOnce());
    const calls = mocks.api.server.sshKeyboardInteractive.mock.calls.map(([input]) => input);
    expect(calls).toEqual([
      { executionTargetId: SSH, action: "begin" },
      { executionTargetId: SSH, action: "answer", round: 1, answer: "pw" },
      { executionTargetId: SSH, action: "answer", round: 2, answer: "000000" },
      { executionTargetId: SSH, action: "begin" },
      { executionTargetId: SSH, action: "answer", round: 1, answer: "pw" },
      { executionTargetId: SSH, action: "answer", round: 2, answer: "123456" },
    ]);
  });

  it("stops after the attempts are exhausted and cancels the login on close", async () => {
    mocks.api.server.sshKeyboardInteractive
      .mockResolvedValueOnce(prompt(1, "(bbcred@vm) Password:", false, 1))
      .mockRejectedValueOnce(
        Object.assign(new Error("Too many incorrect attempts."), { reason: "exhausted" }),
      )
      .mockResolvedValueOnce({ status: "cancelled" });
    const { onClose, onUnlocked } = setup();

    await page.getByLabelText("(bbcred@vm) Password:").fill("bad");
    await page.getByRole("button", { name: "Continue" }).click();
    await expect.element(page.getByText("The login stopped.")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Continue" })).toBeDisabled();
    await page.getByRole("button", { name: "Cancel" }).click();

    await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(mocks.api.server.sshKeyboardInteractive).toHaveBeenLastCalledWith({
      executionTargetId: SSH,
      action: "cancel",
    });
    expect(onUnlocked).not.toHaveBeenCalled();
  });
});
