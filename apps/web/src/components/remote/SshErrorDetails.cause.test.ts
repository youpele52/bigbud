import { describe, expect, it } from "vitest";

import { formatSshErrorDetailsText, sshErrorDetailRows } from "./SshErrorDetails.logic";

const TARGET = "ssh:host=devbox.example&user=alice&port=2222";

describe("SSH error details cause", () => {
  it("shows why an unreachable host could not be reached, after the target", () => {
    const rows = sshErrorDetailRows({ target: TARGET, cause: "Connection timed out" });
    expect(rows.map((row) => row.label)).toEqual(["Target", "Cause"]);
    expect(formatSshErrorDetailsText(rows)).toBe(
      "Target: alice@devbox.example:2222\nCause: Connection timed out",
    );
  });

  it("drops a blank cause", () => {
    expect(sshErrorDetailRows({ cause: "  " }, null)).toEqual([]);
  });
});
