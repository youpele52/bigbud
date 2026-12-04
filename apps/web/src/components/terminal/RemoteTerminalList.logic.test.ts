import type { TerminalRemoteSession } from "@bigbud/contracts/workspace/terminal.remote.ts";
import { describe, expect, it } from "vitest";

import {
  idleRemoteTerminals,
  isRemoteAgentTerminalTarget,
  remoteSessionKey,
  remoteTerminalRows,
} from "./RemoteTerminalList.logic";
import { numberDuplicateTitles } from "./RunningTerminalList.logic";

const target = "ssh:host=box&transport=agent";
const session = (
  terminalId: string,
  extra: Partial<TerminalRemoteSession> = {},
): TerminalRemoteSession => ({
  threadId: "thread",
  terminalId,
  executionTargetId: target,
  resourceId: `pty-${terminalId}`,
  generation: "g",
  epoch: "e",
  status: "running",
  ...extra,
});

const rows = () =>
  remoteTerminalRows({
    sessions: [
      session("terminal-8f1c", { cwd: "/srv/app" }),
      session("terminal-renamed", { cwd: "/srv/api" }),
      session("terminal-a1"),
      session("terminal-b2"),
      session("terminal-gone", { status: "stopped", cwd: "/srv/old" }),
      session("terminal-elsewhere", { threadId: "other" }),
      session("terminal-maybe", { status: "unknown", cwd: "/" }),
    ],
    include: (item) => item.threadId === "thread",
    current: { threadId: "thread", terminalId: "terminal-8f1c" },
    identify: (_thread, id) =>
      id === "terminal-renamed" ? { title: "Build", agent: null, fixed: true } : null,
    liveness: () => ({
      "terminal-8f1c": { busy: false, idleClosesAt: null },
      "terminal-renamed": { busy: true, idleClosesAt: null },
    }),
  });

describe("remote terminal rows", () => {
  it("names shells by known label, folder or a numbered Terminal, never by raw id", () => {
    const [list = []] = numberDuplicateTitles([rows()]);
    expect(list.map((row) => row.title)).toEqual(["app", "Build", "Terminal 1", "Terminal 2", "/"]);
    for (const row of list) expect(row.title).not.toMatch(/terminal-/);
    expect(list.map((row) => row.detail)).toEqual(["/srv/app", "/srv/api", null, null, "/"]);
  });

  it("lists only the selected existing shells and marks the current pane", () => {
    const list = rows();
    expect(list.map((row) => row.session.terminalId)).not.toContain("terminal-gone");
    expect(list.map((row) => row.session.terminalId)).not.toContain("terminal-elsewhere");
    expect(list.map((row) => row.marker)).toEqual(["This pane", null, null, null, null]);
    expect(list[0]).toMatchObject({ key: "pty-terminal-8f1c", order: "thread:terminal-8f1c" });
    expect(remoteSessionKey(list[0]!.session)).toBe("thread:terminal-8f1c");
  });

  it("derives the dot from liveness and the inventory status; Close idle takes known-idle rows", () => {
    const list = rows();
    expect(list.map((row) => row.state)).toEqual(["idle", "busy", "running", "running", "unknown"]);
    expect(idleRemoteTerminals(list).map((row) => row.title)).toEqual(["app"]);
  });

  it("offers remote terminals only for remote-agent SSH targets", () => {
    expect(isRemoteAgentTerminalTarget(target)).toBe(true);
    expect(isRemoteAgentTerminalTarget("ssh:host=box&transport=direct-ssh")).toBe(false);
    expect(isRemoteAgentTerminalTarget("local")).toBe(false);
    expect(isRemoteAgentTerminalTarget(undefined)).toBe(false);
  });
});
