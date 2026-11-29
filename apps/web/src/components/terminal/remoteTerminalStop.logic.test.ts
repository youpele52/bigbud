import type { TerminalRemoteSession } from "@bigbud/contracts/workspace/terminal.remote.ts";
import { afterEach, describe, expect, it } from "vitest";

import { useStore } from "../../stores/main";
import {
  remoteStopCwds,
  stopEach,
  stopFailureMessage,
  stopWithCwds,
} from "./remoteTerminalStop.logic";

const session = (overrides: Partial<TerminalRemoteSession> = {}): TerminalRemoteSession => ({
  threadId: "thread-stop-1",
  terminalId: "term-1",
  executionTargetId: "remote-agent:host",
  resourceId: "pty-1",
  generation: "g1",
  epoch: "e1",
  status: "running",
  ...overrides,
});

const initial = useStore.getState();
afterEach(() => useStore.setState(initial, true));

function seed(worktreePath: string | null) {
  useStore.setState({
    projects: [{ id: "project-1", cwd: "/root/app" }],
    threads: [{ id: "thread-stop-1", projectId: "project-1", worktreePath }],
  } as never);
}

describe("remoteStopCwds", () => {
  it("puts the saved cwd first", () => {
    seed(null);
    expect(remoteStopCwds(session({ cwd: "/root/saved" }))).toEqual(["/root/saved", "/root/app"]);
  });

  it("tries the worktree, then the project folder, when the owner saved none", () => {
    seed(null);
    expect(remoteStopCwds(session())).toEqual(["/root/app"]);
    seed("/root/wt");
    expect(remoteStopCwds(session())).toEqual(["/root/wt", "/root/app"]);
  });

  it("is empty when the thread is unknown", () => {
    useStore.setState({ projects: [], threads: [] } as never);
    expect(remoteStopCwds(session())).toEqual([]);
  });
});

describe("stopWithCwds", () => {
  it("falls back to the next folder when one is refused", async () => {
    const tried: string[] = [];
    await stopWithCwds(["/root/wt", "/root/app"], async (cwd) => {
      tried.push(cwd);
      if (cwd === "/root/wt") throw new Error("folder missing");
    });
    expect(tried).toEqual(["/root/wt", "/root/app"]);
  });

  it("reports the last failure, or the missing-folder copy when there is none", async () => {
    await expect(
      stopWithCwds(["/a"], async () => {
        throw new Error("refused");
      }),
    ).rejects.toThrow("refused");
    await expect(stopWithCwds([], async () => {})).rejects.toThrow("original workspace");
  });
});

describe("stopFailureMessage", () => {
  it("lists each distinct reason with its count", () => {
    expect(stopFailureMessage([new Error("A"), new Error("B"), new Error("A"), "x"])).toBe(
      "4 terminals were not stopped. A (2) B (1) The host did not confirm the stop. (1)",
    );
    expect(stopFailureMessage([new Error("A"), new Error("A")])).toBe(
      "2 terminals were not stopped. A",
    );
  });
});

describe("stopEach", () => {
  it("keeps stopping after a failure and reports the count", async () => {
    const stopped: number[] = [];
    await expect(
      stopEach([1, 2, 3], async (n) => {
        if (n !== 3) throw new Error(`fail ${n}`);
        stopped.push(n);
      }),
    ).rejects.toThrow("2 terminals were not stopped. fail 1 (1) fail 2 (1)");
    expect(stopped).toEqual([3]);
  });

  it("resolves when every stop succeeds", async () => {
    await expect(stopEach([1, 2], async () => {})).resolves.toBeUndefined();
  });
});
