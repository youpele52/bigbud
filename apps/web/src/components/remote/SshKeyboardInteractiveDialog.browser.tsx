import "../../index.css";

import { page } from "vitest/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";

const mocks = vi.hoisted(() => ({
  api: { server: { sshKeyboardInteractive: vi.fn() } },
}));
vi.mock("../../rpc/nativeApi", () => ({ readNativeApi: () => mocks.api }));

import { useStore } from "../../stores/main/main.store";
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

const trustFirst = Object.assign(new Error("Confirm this SSH host's key to continue."), {
  ssh: {
    reason: "auth-required",
    authMode: "host-trust",
    details: {
      target: SSH,
      hostTrust: {
        challengeId: "rust-owner:1",
        host: "vm",
        keyType: "ED25519",
        fingerprint: "SHA256:abc123",
      },
    },
  },
});

function setup(onHostTrustRequired?: (error: unknown) => boolean) {
  const onUnlocked = vi.fn(async () => undefined);
  const onClose = vi.fn();
  return {
    onUnlocked,
    onClose,
    screen: render(
      <SshKeyboardInteractiveDialog
        open
        executionTargetId={SSH}
        externalError={null}
        onClose={onClose}
        onUnlocked={onUnlocked}
        {...(onHostTrustRequired ? { onHostTrustRequired } : {})}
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

    // A plain password prompt is the Password variant; no attempts before a wrong answer.
    await expect
      .element(page.getByRole("heading", { name: "Sign in to bbcred@vm:42998" }))
      .toBeVisible();
    await expect.element(page.getByTestId("ssh-target-line")).toMatchTextContent("bbcred@vm:42998");
    await expect.element(page.getByText("The server is asking for your password.")).toBeVisible();
    await expect
      .element(page.getByText("(used for this connection only, never saved)"))
      .toBeVisible();
    expect(page.getByRole("alert").query()).toBeNull();
    expect(document.body.textContent).not.toMatch(/attempts? left|Prompt 1|ssh:/u);
    const password = page.getByLabelText("Password", { exact: true });
    await expect.element(password).toHaveAttribute("type", "password");
    await password.fill("pw");
    await page.getByRole("button", { name: "Sign in" }).click();

    // The second prompt carries the server's name, instruction and echo flag.
    await expect
      .element(page.getByRole("heading", { name: "Sign in to bbcred@vm:42998 · Step 2" }))
      .toBeVisible();
    const code = page.getByLabelText("(bbcred@vm) Verification code:");
    await expect.element(code).toHaveAttribute("type", "text");
    await expect.element(page.getByText("Second factor")).toBeVisible();
    await expect.element(page.getByText("Use the code from your token.")).toBeVisible();
    await expect.element(code).toHaveValue("");
    await code.fill("000000");
    await page.getByRole("button", { name: "Sign in" }).click();

    // A refused login begins a new one with one attempt fewer; now both steps are known.
    await expect
      .element(page.getByRole("alert"))
      .toMatchTextContent("Incorrect answer. 2 attempts left.");
    await expect
      .element(page.getByRole("heading", { name: "Sign in to bbcred@vm:42998 · Step 1 of 2" }))
      .toBeVisible();
    await page.getByLabelText("Password", { exact: true }).fill("pw");
    await page.getByRole("button", { name: "Continue" }).click();
    await expect
      .element(page.getByRole("heading", { name: "Sign in to bbcred@vm:42998 · Step 2 of 2" }))
      .toBeVisible();
    await page.getByLabelText("(bbcred@vm) Verification code:").fill("123456");
    await page.getByRole("button", { name: "Sign in" }).click();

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

  it("words a refused password-only login with its attempts left", async () => {
    mocks.api.server.sshKeyboardInteractive
      .mockResolvedValueOnce(prompt(1, "bbcred@vm's password:", false))
      .mockRejectedValueOnce(rejected)
      .mockResolvedValueOnce(prompt(1, "bbcred@vm's password:", false, 1));
    setup();
    await page.getByLabelText("Password", { exact: true }).fill("bad");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect
      .element(page.getByRole("alert"))
      .toMatchTextContent("Wrong password. 1 attempt left.");
    await expect
      .element(page.getByRole("heading", { name: "Sign in to bbcred@vm:42998" }))
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: "Sign in" })).toBeVisible();
  });

  it("titles the prompt with the workspace Display name and keeps the address line", async () => {
    useStore.setState({
      projects: [
        { id: "p1", name: "dev 1", cwd: "/srv", workspaceExecutionTargetId: SSH } as never,
      ],
    });
    try {
      mocks.api.server.sshKeyboardInteractive.mockResolvedValueOnce(
        prompt(1, "bbcred@vm's password:", false),
      );
      setup();
      await expect.element(page.getByRole("heading", { name: "Sign in to dev 1" })).toBeVisible();
      const line = page.getByTestId("ssh-target-line");
      await expect.element(line.getByText("dev 1", { exact: true })).toBeVisible();
      await expect.element(line.getByText("bbcred@vm:42998")).toHaveClass(/font-mono/);
    } finally {
      useStore.setState({ projects: [] });
    }
  });

  it("stops after the attempts are exhausted and cancels the login on close", async () => {
    mocks.api.server.sshKeyboardInteractive
      .mockResolvedValueOnce(prompt(1, "(bbcred@vm) Password:", false, 1))
      .mockRejectedValueOnce(
        Object.assign(new Error("Too many incorrect attempts."), { reason: "exhausted" }),
      )
      .mockResolvedValueOnce({ status: "cancelled" });
    const { onClose, onUnlocked } = setup();

    await page.getByLabelText("Password", { exact: true }).fill("bad");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect
      .element(page.getByRole("alert"))
      .toMatchTextContent(
        "Too many wrong attempts. Disconnect and reconnect to start a new sign-in.",
      );
    await expect.element(page.getByRole("button", { name: "Sign in" })).toBeDisabled();
    await page.getByRole("button", { name: "Cancel" }).click();

    await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(mocks.api.server.sshKeyboardInteractive).toHaveBeenLastCalledWith({
      executionTargetId: SSH,
      action: "cancel",
    });
    expect(onUnlocked).not.toHaveBeenCalled();
  });

  it("puts focus on the password field with a Sign in button and no target-only Details", async () => {
    mocks.api.server.sshKeyboardInteractive.mockResolvedValueOnce(
      prompt(1, "(bbcred@vm) Password:", false),
    );
    render(
      <SshKeyboardInteractiveDialog
        open
        executionTargetId={SSH}
        externalError={null}
        details={{ target: SSH, destination: "bbcred@vm" } as never}
        onClose={vi.fn()}
        onUnlocked={vi.fn(async () => undefined)}
      />,
    );
    const field = page.getByLabelText(/password/i);
    await expect.element(field).toBeVisible();
    await expect.element(field).toHaveFocus();
    await expect.element(page.getByRole("button", { name: /sign in/i })).toBeVisible();
    // The header already names the host: no Details that would only repeat it.
    expect(page.getByTestId("ssh-error-details").query()).toBeNull();
  });

  it("shows the login failure when its host refuses the host-trust hand-off", async () => {
    mocks.api.server.sshKeyboardInteractive.mockRejectedValueOnce(trustFirst);
    const onHostTrustRequired = vi.fn(() => false);
    setup(onHostTrustRequired);
    // Never an empty dialog: the refusal shows as the login's own error.
    await expect
      .element(page.getByRole("alert"))
      .toMatchTextContent("Confirm vm's key to continue.");
    expect(onHostTrustRequired).toHaveBeenCalledWith(trustFirst);
  });

  it("clears the stale restart error once the host-trust hand-off is taken", async () => {
    mocks.api.server.sshKeyboardInteractive
      .mockResolvedValueOnce(prompt(1, "(bbcred@vm) Password:", false))
      .mockRejectedValueOnce(rejected)
      .mockRejectedValueOnce(trustFirst);
    const onHostTrustRequired = vi.fn(() => true);
    setup(onHostTrustRequired);
    await page.getByLabelText("Password", { exact: true }).fill("bad");
    await page.getByRole("button", { name: "Sign in" }).click();
    await vi.waitFor(() => expect(onHostTrustRequired).toHaveBeenCalledWith(trustFirst));
    await vi.waitFor(() => expect(page.getByRole("alert").query()).toBeNull());
  });
});
