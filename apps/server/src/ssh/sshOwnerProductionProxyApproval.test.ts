import { describe, expect, it, vi } from "vitest";

import type { ProxyCommandApproval } from "./sshOwnerPickerProof.codec.proxyApproval.ts";
import { PickerProofOwnerError } from "./sshOwnerPickerProof.codec.wire.ts";
import type { SshOwnerTargetDescriptor } from "./sshOwnerProductionClient.launch.ts";
import {
  approveProductionSshProxyCommand,
  proxyApprovalRequired,
  SSH_PROXY_APPROVAL_REQUIRED_MESSAGE,
} from "./sshOwnerProductionProxyApproval.ts";
import type { SshOwnerProductionRegistration } from "./sshOwnerProductionRegistry.ts";
import { SshTargetAuthRequiredError } from "./sshTargetUnavailable.ts";

const TARGET = "ssh:devbox";
const descriptor = { kind: "alias", targetId: "devbox" } as SshOwnerTargetDescriptor;
const token = new Uint8Array(32).fill(0xa7);
const answer = (state: ProxyCommandApproval["state"]): ProxyCommandApproval => ({
  targetId: "devbox",
  state,
  kind: "proxyCommand",
  commandText: "/opt/tools/connect devbox 22",
  executablePath: "/opt/tools/connect",
  executableSha256: "5c".repeat(32),
  challenge: state === "required" || state === "changed" ? token : new Uint8Array(),
  expiresInMs: 300_000,
  refusedDirective: state === "directiveRefused" ? "KnownHostsCommand" : "",
});

function owner(inspect: ProxyCommandApproval, approve = answer("clear")) {
  const client = {
    inspect: vi.fn(async () => inspect),
    approve: vi.fn(async () => approve),
    revoke: vi.fn(),
    list: vi.fn(),
  };
  const read = () =>
    ({ handle: { proxyApprovals: client } }) as unknown as SshOwnerProductionRegistration;
  return { client, read };
}

const required = new PickerProofOwnerError("proxyCommandApprovalRequired");

describe("production proxy command approval (U27 step 4 / U32)", () => {
  it("prompts with the exact command and approves it once through an opaque id", async () => {
    const { client, read } = owner(answer("required"));
    const prompt = await proxyApprovalRequired(descriptor, TARGET, required, read).catch(
      (error: unknown) => error,
    );
    expect(prompt).toBeInstanceOf(SshTargetAuthRequiredError);
    const error = prompt as SshTargetAuthRequiredError;
    expect(error.authMode).toBe("proxy-command");
    expect(client.inspect).toHaveBeenCalledWith("devbox");
    // The command, path and digest are structured details, never message text.
    expect(error.message).toBe(SSH_PROXY_APPROVAL_REQUIRED_MESSAGE);
    expect(error.message).not.toContain("/opt/tools/connect");
    const challenge = error.details!.proxyApproval!;
    expect(challenge).toMatchObject({
      kind: "proxy-command",
      executablePath: "/opt/tools/connect",
      changed: false,
    });
    expect(challenge.challengeId).not.toContain("a7a7");
    const input = { executionTargetId: TARGET, challengeId: challenge.challengeId };
    await expect(approveProductionSshProxyCommand(input, read)).resolves.toEqual({
      message: "SSH command approved.",
    });
    expect(client.approve).toHaveBeenCalledWith(token);
    // Single use.
    await expect(approveProductionSshProxyCommand(input, read)).rejects.toMatchObject({
      code: "invalidChallenge",
    });
  });

  it("names a refused directive and never prompts for a structured target", async () => {
    const refused = owner(answer("directiveRefused"));
    const refusal = await proxyApprovalRequired(descriptor, TARGET, required, refused.read).catch(
      (error: unknown) => error as Error,
    );
    expect(refusal.message).toMatch(/this SSH host uses KnownHostsCommand/u);
    expect(refusal.message).not.toContain("devbox");
    const structured = { kind: "structured", targetId: TARGET } as SshOwnerTargetDescriptor;
    const other = owner(answer("required"));
    await expect(
      proxyApprovalRequired(structured, TARGET, required, other.read),
    ).rejects.not.toBeInstanceOf(SshTargetAuthRequiredError);
    expect(other.client.inspect).not.toHaveBeenCalled();
  });

  it("cancel approves nothing", async () => {
    const { client, read } = owner(answer("changed"));
    const prompt = (await proxyApprovalRequired(descriptor, TARGET, required, read).catch(
      (error: unknown) => error,
    )) as SshTargetAuthRequiredError;
    const { challengeId, changed } = prompt.details!.proxyApproval!;
    expect(changed).toBe(true);
    await approveProductionSshProxyCommand(
      { executionTargetId: TARGET, challengeId, cancel: true },
      read,
    );
    expect(client.approve).not.toHaveBeenCalled();
  });
});
