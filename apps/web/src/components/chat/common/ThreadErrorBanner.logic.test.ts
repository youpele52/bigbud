import { describe, expect, it } from "vitest";

import { threadFailureCopy } from "./ThreadErrorBanner.logic";

const host = {
  displayName: "CAESAR",
  alias: null,
  user: "dev",
  host: "10.0.0.5",
  port: null,
  jumps: [],
  jumpCount: 0,
};

describe("thread failure banner copy", () => {
  it("names a remote workspace's host by display name, without raw target ids", () => {
    const id = "ssh:host=10.0.0.5&user=dev&auth=password&transport=direct-ssh";
    const copy = threadFailureCopy({
      error: `The SSH connection to ${id} was lost.`,
      remote: { executionTargetId: id, hostLabel: "10.0.0.5" },
      host,
    });
    expect(copy.title).toBe("Thread failed on CAESAR (10.0.0.5)");
    expect(copy.description).not.toContain("ssh:host=");
  });

  it("falls back to the host label, and leaves local threads unchanged", () => {
    expect(
      threadFailureCopy({
        error: "x",
        remote: { executionTargetId: "ssh:box", hostLabel: "box" },
        host: null,
      }).title,
    ).toBe("Thread failed on box");
    expect(threadFailureCopy({ error: "boom", remote: null, host: null })).toEqual({
      title: "Thread failed",
      description: "boom",
    });
  });
});
