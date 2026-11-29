import { describe, expect, it } from "vitest";

import { presentSshKeyboardInteractiveStep } from "./SshKeyboardInteractiveDialog.present";
import {
  formatSshSignInTitle,
  formatSshTrustTitle,
  formatSshWrongAttempt,
  isSshPasswordPrompt,
  presentSshErrorMessage,
  SSH_HOST_IDENTITY_CHANGED_MESSAGE,
  SSH_TOO_MANY_ATTEMPTS_MESSAGE,
} from "./SshSignIn.logic";
import type { SshTargetDescriptor } from "./SshTargetLine.logic";

const ID = "ssh:host=159.195.252.150&user=root&auth=password";
const alias: SshTargetDescriptor = {
  displayName: null,
  alias: "dev-1",
  user: "root",
  host: "159.195.252.150",
  port: null,
  jumps: [],
  jumpCount: 0,
};
const plain: SshTargetDescriptor = { ...alias, alias: null };
const named: SshTargetDescriptor = { ...alias, displayName: "dev 1" };

describe("sign-in titles", () => {
  it("names the alias, else user@host, and adds steps only once known", () => {
    expect(formatSshSignInTitle(alias)).toBe("Sign in to dev-1");
    expect(formatSshSignInTitle(plain)).toBe("Sign in to root@159.195.252.150");
    expect(formatSshSignInTitle(alias, { current: 1, total: null })).toBe("Sign in to dev-1");
    expect(formatSshSignInTitle(alias, { current: 2, total: null })).toBe(
      "Sign in to dev-1 · Step 2",
    );
    expect(formatSshSignInTitle(alias, { current: 2, total: 3 })).toBe(
      "Sign in to dev-1 · Step 2 of 3",
    );
    expect(formatSshSignInTitle(alias, { current: 1, total: 1 })).toBe("Sign in to dev-1");
    expect(formatSshTrustTitle(alias)).toBe("Trust dev-1?");
  });

  it("prefers the workspace Display name over the alias", () => {
    expect(formatSshSignInTitle(named)).toBe("Sign in to dev 1");
    expect(formatSshTrustTitle(named)).toBe("Trust dev 1?");
  });
});

describe("attempts", () => {
  it("words a wrong attempt with singular and plural counts", () => {
    expect(formatSshWrongAttempt("passphrase", 2)).toBe("Wrong passphrase. 2 attempts left.");
    expect(formatSshWrongAttempt("password", 1)).toBe("Wrong password. 1 attempt left.");
    expect(formatSshWrongAttempt("answer", 2)).toBe("Incorrect answer. 2 attempts left.");
    expect(formatSshWrongAttempt("passphrase")).toBe("Wrong passphrase.");
  });
});

describe("isSshPasswordPrompt", () => {
  it("detects OpenSSH password prompts only", () => {
    expect(isSshPasswordPrompt("root@159.195.252.150's password: ")).toBe(true);
    expect(isSshPasswordPrompt("Password:")).toBe(true);
    expect(isSshPasswordPrompt("(bbcred@vm) Password:")).toBe(true);
    expect(isSshPasswordPrompt("Verification code:")).toBe(false);
    expect(isSshPasswordPrompt("New password for root:")).toBe(false);
  });
});

describe("presentSshErrorMessage", () => {
  it("words unreachable hosts and changed identities plainly", () => {
    expect(
      presentSshErrorMessage(
        "ssh: connect to host 159.195.252.150 port 22: Connection refused",
        alias,
        ID,
      ),
    ).toBe(
      "Can't reach dev-1 (159.195.252.150). Check your VPN or network connection, then retry.",
    );
    expect(
      presentSshErrorMessage(
        "ssh: connect to host 159.195.252.150 port 22: Connection refused",
        named,
        ID,
      ),
    ).toBe(
      "Can't reach dev 1 (159.195.252.150). Check your VPN or network connection, then retry.",
    );
    expect(
      presentSshErrorMessage(
        "ssh: connect to host 159.195.252.150 port 22: Connection refused",
        plain,
        ID,
      ),
    ).toBe("Can't reach 159.195.252.150. Check your VPN or network connection, then retry.");
    // The SSH owner's own unreachable-host text names the host the same way.
    expect(
      presentSshErrorMessage(
        "Can't reach this SSH host. Check your VPN or network connection, then retry.",
        alias,
        ID,
      ),
    ).toBe(
      "Can't reach dev-1 (159.195.252.150). Check your VPN or network connection, then retry.",
    );
    expect(
      presentSshErrorMessage(
        "Can't reach the jump host for this SSH host. Check your VPN or network connection, then retry.",
        alias,
        ID,
      ),
    ).toBe(
      "Can't reach the jump host for dev-1 (159.195.252.150). Check your VPN or network connection, then retry.",
    );
    expect(
      presentSshErrorMessage(
        "The SSH host key changed. The SSH owner refused the connection.",
        alias,
        ID,
      ),
    ).toBe(SSH_HOST_IDENTITY_CHANGED_MESSAGE);
    // The current server wording, and the earlier one, read the same.
    expect(
      presentSshErrorMessage("The SSH host key changed, so bigbud refused to connect.", alias, ID),
    ).toBe(SSH_HOST_IDENTITY_CHANGED_MESSAGE);
  });

  it("never shows internal target ids", () => {
    const text = presentSshErrorMessage(
      `SSH password is required for ${ID}. Re-enter it before using this target.`,
      alias,
      ID,
    );
    expect(text).toBe(
      "SSH password is required for dev-1 (159.195.252.150). Re-enter it before using this target.",
    );
    expect(presentSshErrorMessage(`Incorrect password for ${ID}.`, alias, ID)).toBe(
      "Wrong password.",
    );
    expect(presentSshErrorMessage("Failed for ssh:other-box.", null)).toBe("Failed for other-box.");
  });
});

const prompt = (round: number, text: string, attemptsRemaining = 3) => ({
  round,
  name: "",
  instruction: "",
  prompt: text,
  echo: false,
  attemptsRemaining,
  answerDeadlineMs: 120_000,
});

describe("presentSshKeyboardInteractiveStep", () => {
  const base = {
    target: alias,
    executionTargetId: ID,
    knownSteps: null,
    refusedKind: "answer" as const,
    failureReason: undefined,
    error: null,
  };

  it("presents a password prompt as the Password variant without attempts", () => {
    const view = presentSshKeyboardInteractiveStep({
      ...base,
      prompt: prompt(1, "root@159.195.252.150's password:"),
    });
    expect(view).toEqual({
      title: "Sign in to dev-1",
      description: "The server is asking for your password.",
      fieldLabel: "Password",
      submitLabel: "Sign in",
      error: null,
    });
  });

  it("labels other prompts with the server's text and counts known steps", () => {
    const view = presentSshKeyboardInteractiveStep({
      ...base,
      prompt: prompt(1, "  Verification code:  ", 2),
      knownSteps: 2,
      failureReason: "rejected",
      error: `The SSH login for ${ID} was not accepted.`,
    });
    expect(view.title).toBe("Sign in to dev-1 · Step 1 of 2");
    expect(view.fieldLabel).toBe("Verification code:");
    expect(view.submitLabel).toBe("Continue");
    expect(view.error).toBe("Incorrect answer. 2 attempts left.");
  });

  it("words a refused password login and an exhausted one", () => {
    expect(
      presentSshKeyboardInteractiveStep({
        ...base,
        prompt: prompt(1, "Password:", 1),
        knownSteps: 1,
        refusedKind: "password",
        failureReason: "rejected",
        error: "x",
      }).error,
    ).toBe("Wrong password. 1 attempt left.");
    expect(
      presentSshKeyboardInteractiveStep({
        ...base,
        prompt: null,
        failureReason: "exhausted",
        error: "Too many incorrect attempts.",
      }).error,
    ).toBe(SSH_TOO_MANY_ATTEMPTS_MESSAGE);
  });
});

describe("neutral server host phrase", () => {
  it("names the target where value-free server text says this SSH host", () => {
    expect(
      presentSshErrorMessage("The terminal on this SSH host stopped responding.", named, ID),
    ).toBe("The terminal on dev 1 (159.195.252.150) stopped responding.");
    expect(
      presentSshErrorMessage(
        "This SSH host refused this workspace folder: it is missing.",
        alias,
        ID,
      ),
    ).toBe("dev-1 (159.195.252.150) refused this workspace folder: it is missing.");
    expect(
      presentSshErrorMessage("Reconnect this SSH host to continue.", null, "ssh:host=box&user=me"),
    ).toBe("Reconnect box to continue.");
    // Without a known target the neutral phrase stays readable.
    expect(presentSshErrorMessage("The command on this SSH host timed out.", null)).toBe(
      "The command on this SSH host timed out.",
    );
  });
});
