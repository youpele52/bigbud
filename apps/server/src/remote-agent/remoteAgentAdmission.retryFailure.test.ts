import { describe, expect, it } from "vitest";
import { SshOwnerClientOwnerError } from "../ssh/sshOwnerClient.codec.wire.ts";
import {
  REMOTE_AGENT_RETRY_FAILURE_MESSAGES,
  remoteAgentRetryFailureCategory,
} from "./remoteAgentAdmission.retryFailure.ts";

describe("remote-agent retry failure classification", () => {
  it.each([
    ["authRequired", "authentication"],
    ["hostKeyChanged", "host-key"],
    ["targetUnreachableNoRoute", "network"],
  ] as const)("classifies typed SSH owner error %s as %s", (code, category) => {
    const ownerError = new SshOwnerClientOwnerError(code);
    expect(remoteAgentRetryFailureCategory(ownerError)).toBe(category);
    expect(
      remoteAgentRetryFailureCategory(new Error("proxy preflight failed", { cause: ownerError })),
    ).toBe(category);
  });

  it.each([
    ["Permission denied (publickey)", "authentication"],
    ["Host key verification failed", "host-key"],
    ["Connection timed out", "network"],
    ["Could not resolve hostname host.example", "network"],
    ["Unexpected protocol frame", "agent-unavailable"],
  ] as const)("classifies %s as %s", (source, category) => {
    expect(remoteAgentRetryFailureCategory(new Error(source))).toBe(category);
    expect(REMOTE_AGENT_RETRY_FAILURE_MESSAGES[category]).not.toContain(source);
  });
});
