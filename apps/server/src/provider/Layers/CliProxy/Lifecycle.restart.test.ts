import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";

import type { CliProxyCommandResult } from "../../Services/CliProxy/Lifecycle.ts";
import { makeCliProxyLifecycle } from "./Lifecycle.ts";

/** A child without a pid, so stopping it never signals a real process. */
function fakeChild() {
  const child = Object.assign(new EventEmitter(), {
    exitCode: null as number | null,
    pid: undefined,
    kill: vi.fn(() => {
      child.exitCode = 0;
      queueMicrotask(() => child.emit("exit", 0));
      return true;
    }),
  });
  return child;
}
const direct = async (command: string): Promise<CliProxyCommandResult> =>
  command === "cli-proxy-api" ? { _tag: "available" } : { _tag: "missing" };

describe("restarting CLIProxyAPI after an update", () => {
  it("replaces the process bigbud started, with the same settings", async () => {
    const children = [fakeChild(), fakeChild()];
    const spawnDirect = vi.fn(() => children[spawnDirect.mock.calls.length - 1] as never);
    const lifecycle = makeCliProxyLifecycle({
      commandRunner: direct,
      platform: "darwin",
      spawnDirect,
    });
    await lifecycle.activate({ configPath: "/tmp/one.yaml" });
    await expect(lifecycle.restart()).resolves.toBe("restarted");
    expect(children[0]?.kill).toHaveBeenCalledOnce();
    expect(children[1]?.kill).not.toHaveBeenCalled();
    expect(spawnDirect).toHaveBeenCalledTimes(2);
    expect(spawnDirect.mock.calls[1]).toEqual(spawnDirect.mock.calls[0]);
    lifecycle.close();
  });

  it("leaves a proxy that someone else started alone", async () => {
    const spawnDirect = vi.fn();
    const lifecycle = makeCliProxyLifecycle({
      commandRunner: direct,
      platform: "darwin",
      spawnDirect,
    });
    await expect(lifecycle.restart()).resolves.toBe("not_owned");
    expect(spawnDirect).not.toHaveBeenCalled();
    lifecycle.close();
  });
});
