import { describe, expect, it } from "vitest";

import {
  formatSshErrorDetailsText,
  SSH_RAW_FAILURE_HEADLINE,
  splitSshErrorText,
  sshErrorDetailRows,
} from "./SshErrorDetails.logic";
import { sshErrorDetailsToastAction } from "./SshErrorDetailsDialog.store";

const TARGET = "ssh:host=devbox.example&user=alice&port=2222";

describe("SSH error details rows", () => {
  it("lists the target, key and raw output in order, never the internal id", () => {
    const rows = sshErrorDetailRows({
      target: TARGET,
      keyPath: "/Users/alice/.ssh/id_ed25519",
      raw: "ssh: connect to host devbox.example port 2222: Connection refused",
    });
    expect(rows.map((row) => row.label)).toEqual(["Target", "Key", "SSH output"]);
    expect(rows[0]!.value).toBe("alice@devbox.example:2222");
    expect(rows.some((row) => row.value.includes("ssh:host="))).toBe(false);
    expect(rows[2]!.block).toBe(true);
    expect(formatSshErrorDetailsText(rows)).toBe(
      "Target: alice@devbox.example:2222\nKey: /Users/alice/.ssh/id_ed25519\nSSH output:\nssh: connect to host devbox.example port 2222: Connection refused",
    );
  });

  it("uses the prompt's own target when the details do not name one", () => {
    expect(sshErrorDetailRows({ keyPath: "/k" }, TARGET).map((row) => row.label)).toEqual([
      "Target",
      "Key",
    ]);
    expect(sshErrorDetailRows(null, TARGET)).toEqual([]);
    expect(sshErrorDetailRows({}, null)).toEqual([]);
  });

  it("hides a Details that would only repeat the target, and keeps it whole otherwise", () => {
    const hide = { hideTargetOnly: true };
    expect(sshErrorDetailRows({ target: TARGET }, TARGET, hide)).toEqual([]);
    expect(sshErrorDetailRows({}, "ssh:dev-1", hide)).toEqual([]);
    // Anything beyond the target keeps every row, the target included.
    expect(sshErrorDetailRows({ keyPath: "/k" }, TARGET, hide).map((row) => row.label)).toEqual([
      "Target",
      "Key",
    ]);
  });

  it("drops blank or control-only values so Details never shows an empty field", () => {
    expect(sshErrorDetailRows({ raw: "\n  \n" }, null)).toEqual([]);
    expect(sshErrorDetailRows({ raw: "\u001b[0m\r\n", keyPath: "  " }, null)).toEqual([]);
    expect(sshErrorDetailRows({ destination: " ", raw: "  " })).toEqual([]);
    expect(sshErrorDetailRows({ raw: "  \u001b[31mPermission denied\u001b[0m\n" }, null)).toEqual([
      { label: "SSH output", value: "Permission denied", block: true },
    ]);
    // No rows means no "Show details" button on the toast either.
    expect(
      sshErrorDetailsToastAction({ title: "t", message: "m", details: { raw: " \n" } }),
    ).toBeUndefined();
  });

  it("moves raw OpenSSH output of a text-only failure to the details", () => {
    expect(splitSshErrorText("Turn failed: Permission denied (publickey).", TARGET)).toEqual({
      message: "Turn failed.",
      details: { target: TARGET, raw: "Permission denied (publickey)." },
    });
    expect(splitSshErrorText("Host key verification failed.")).toEqual({
      message: SSH_RAW_FAILURE_HEADLINE,
      details: { raw: "Host key verification failed." },
    });
    // Unreachable keeps its text: the headline presenter words it as "Can't reach …".
    const unreachable = "ssh: connect to host devbox port 22: Connection refused";
    expect(splitSshErrorText(unreachable)?.message).toBe(unreachable);
    expect(splitSshErrorText("The folder is unavailable.")).toBeNull();
  });
});
