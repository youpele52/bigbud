import { describe, expect, it } from "vitest";
import * as Schema from "effect/Schema";
import { ServerConnectRemoteAgentInput } from "./server.remoteAgentInstall";
import { ServerInstallRemoteAgentError } from "./server";

describe("remote-agent retry contract", () => {
  it("accepts the separate existing-runtime retry intent", () => {
    expect(
      Schema.decodeUnknownSync(ServerConnectRemoteAgentInput)({
        executionTargetId: "ssh:host=fixture&transport=agent",
        requestId: "retry-id",
        intent: "retry-existing",
        replace: false,
      }).intent,
    ).toBe("retry-existing");
  });

  it.each(["authentication", "host-key", "network", "agent-unavailable"] as const)(
    "accepts safe %s failure details without raw SSH output",
    (failureCategory) => {
      const error = Schema.decodeUnknownSync(ServerInstallRemoteAgentError)({
        _tag: "ServerInstallRemoteAgentError",
        message: "The configured remote agent could not be reached.",
        failureCategory,
      });
      expect(error.failureCategory).toBe(failureCategory);
      expect(error.message).not.toContain("permission denied");
    },
  );
});
