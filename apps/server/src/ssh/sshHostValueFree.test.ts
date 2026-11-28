import { describe, expect, it } from "vitest";
import { Cause } from "effect";
import { SSH_HOST_PHRASE } from "@bigbud/contracts/constants/sshHost.constant.ts";
import { ServerVerifyExecutionTargetError } from "@bigbud/contracts/server/server.ts";
import { GitCommandError } from "@bigbud/contracts/workspace/git.errors.ts";
import { TerminalExecutionTargetError } from "@bigbud/contracts/workspace/terminal.ts";
import { OrchestrationDispatchCommandError } from "@bigbud/contracts/orchestration/orchestration.rpc.ts";
import { attachSshInfo } from "./sshErrorDetails.attach.ts";
import { toDispatchCommandError } from "../ws/wsDispatchCommandError.ts";
import { OrchestrationCommandInvariantError } from "../orchestration/Errors.ts";
import { NativeSshPtyHostLostError } from "../terminal/Services/PTY.ts";
import { shellInventoryUnavailableDetail } from "../terminal/Layers/Manager.shell.inventory.ts";
import { hostFenceError } from "./sshOwnerPickerProof.client.session.targetGate.helpers.ts";
import { nameFolderRefusalHost } from "./sshOwnerPickerProof.client.workspace.hostNamed.ts";
import { PickerProofOwnerError } from "./sshOwnerPickerProof.codec.wire.ts";
import { terminalAdapterMessages } from "./sshOwnerPickerProof.terminalAdapter.types.ts";
import { ownerShellError } from "./sshShellRunner.owner.ts";
import { sshRpcFailure } from "./sshErrorDetails.ts";
import { credentialPromptFor } from "./sshOwnerPickerProof.client.credentialPrompt.ts";
import {
  buildSshHostTrustRequiredMessage,
  buildSshKeyPassphraseRequiredMessage,
  buildSshPasswordRequiredMessage,
  SshTargetAuthRequiredError,
} from "./sshTargetUnavailable.ts";
import { SSH_PROXY_APPROVAL_REQUIRED_MESSAGE } from "./sshOwnerProductionProxyApproval.ts";
import { keyboardInteractiveFailure } from "../ws/wsSshKeyboardInteractive.ts";

// Server error text reaches traces and logs: it never names the host, user or alias.
const target = "ssh:host=secret-box.example&user=alice&port=2222&transport=direct-ssh";
const values = /secret-box|alice|2222|ssh:host/u;

function coded(code: string) {
  return Object.assign(new Error("owner refusal"), { code });
}

describe("value-free SSH server messages", () => {
  it("never embeds the target's host or user, and uses the neutral phrase", () => {
    const texts = [
      ...Object.values(terminalAdapterMessages()),
      hostFenceError().message,
      new NativeSshPtyHostLostError(SSH_HOST_PHRASE).message,
      shellInventoryUnavailableDetail(target, "timed-out"),
      shellInventoryUnavailableDetail("ssh:host=dev-1&transport=agent", "probe-failed"),
      ...[
        "shellTimedOut",
        "shellCancelled",
        "outcomeUnknown",
        "workspacePathDenied",
        "ownerUnavailable",
        "sessionQuota",
      ].map((code) => ownerShellError(coded(code))),
      (
        nameFolderRefusalHost(new PickerProofOwnerError("workspacePathDenied"), {
          executionTargetId: target,
        }) as Error
      ).message,
    ];
    for (const text of texts) {
      expect(text).not.toMatch(values);
      expect(text).not.toMatch(/dev-1/u);
      expect(text).toMatch(/[Tt]his SSH host/u);
    }
  });
});

describe("value-free SSH sign-in prompts and errors", () => {
  const keyPath = "/Users/alice/.ssh/secret-box_ed25519";
  const raw = "ssh: connect to host secret-box.example port 2222: Connection refused";

  it("keeps prompt texts free of the destination, key path and challenges", async () => {
    const passphrase = (await credentialPromptFor(
      new PickerProofOwnerError("credentialRequired"),
      { kind: "credentialLock" },
      target,
      async () =>
        ({
          kind: "credentialState",
          value: { credential: "keyPassphrase", unlocked: false, identity: keyPath },
        }) as never,
    )) as SshTargetAuthRequiredError;
    const texts = [
      buildSshPasswordRequiredMessage(),
      buildSshKeyPassphraseRequiredMessage(),
      buildSshHostTrustRequiredMessage(),
      SSH_PROXY_APPROVAL_REQUIRED_MESSAGE,
      passphrase.message,
      keyboardInteractiveFailure(coded("credentialRejected")).message,
    ];
    for (const text of texts) {
      expect(text).not.toMatch(values);
      expect(text).not.toMatch(/\.ssh|SHA256|\{/u);
      expect(text).toMatch(/[Tt]his SSH host/u);
    }
    // The specifics are structured details, for the client only.
    expect(passphrase.details).toEqual({ target, keyPath });
  });

  it("moves raw OpenSSH output to details and never traces the details", () => {
    const failure = sshRpcFailure(new Error(raw), "fallback", target);
    expect(failure.message).not.toMatch(values);
    expect(failure.ssh?.details).toEqual({ target, raw });
    const prompt = new SshTargetAuthRequiredError(
      target,
      "host-trust",
      buildSshHostTrustRequiredMessage(),
      {
        target,
        hostTrust: {
          challengeId: "rust-owner:x",
          host: "secret-box.example:2222",
          keyType: "ED25519",
          fingerprint: "SHA256:abc",
        },
      },
    );
    for (const cause of [new Error(raw), prompt]) {
      const error = new ServerVerifyExecutionTargetError(sshRpcFailure(cause, "x"));
      // A trace records the failure's pretty cause: name and message only.
      const traced = Cause.pretty(Cause.fail(error));
      expect(traced).not.toMatch(values);
      expect(traced).not.toMatch(/SHA256|Connection refused/u);
      expect(error.ssh?.details).toBeDefined();
    }
  });

  it("keeps attached details on terminal, Git and dispatch errors out of their traces", () => {
    const keyPrompt = new SshTargetAuthRequiredError(
      target,
      "ssh-key-passphrase",
      buildSshKeyPassphraseRequiredMessage(),
      { target, keyPath },
    );
    const errors = [
      attachSshInfo(
        new GitCommandError({
          operation: "status",
          command: "direct workspace Git",
          cwd: "/srv/app",
          detail: "The direct workspace Git owner could not complete the request.",
          cause: keyPrompt,
        }),
      ),
      attachSshInfo(
        new TerminalExecutionTargetError({
          threadId: "t",
          terminalId: "1",
          executionTargetId: target,
          detail: "The terminal could not start.",
          cause: keyPrompt,
        }),
      ),
      toDispatchCommandError(
        new OrchestrationCommandInvariantError({
          commandType: "project.create",
          detail: "Could not reserve '/srv/app' on this SSH host.",
          ssh: sshRpcFailure(new Error(raw), "x", target).ssh!,
        }),
        "fallback",
      ),
    ];
    for (const error of errors) {
      expect((error as { ssh?: unknown }).ssh).toBeDefined();
      const traced = Cause.pretty(Cause.fail(error));
      expect(traced).not.toMatch(values);
      expect(traced).not.toMatch(/\.ssh|Connection refused/u);
    }
    expect(errors[2]).toBeInstanceOf(OrchestrationDispatchCommandError);
  });
});
