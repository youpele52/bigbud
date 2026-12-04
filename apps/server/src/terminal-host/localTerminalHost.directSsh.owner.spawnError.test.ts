import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";

import { nativeSpawnFailureFacts } from "./localTerminalHost.directSsh.owner.spawnError.ts";
import { input, setup } from "./localTerminalHost.directSsh.owner.policy.testUtils.ts";

const failSpawn = (f: Awaited<ReturnType<typeof setup>>) =>
  Effect.runPromise(f.native.spawn(input).pipe(Effect.flip));

/**
 * Found live: a defect in bigbud's own terminal records failed every SSH terminal with a
 * message that blamed the host and left no trace in the log.
 */
describe("native SSH terminal start failures", () => {
  it("reports a failed local reservation as a bigbud problem and never opens a terminal", async () => {
    const f = await setup();
    vi.spyOn(f.store, "reserve").mockRejectedValue(new Error("Runtime socket path is too long."));
    const failure = await failSpawn(f);
    expect(failure.message).toMatch(/inside bigbud, not the SSH host/u);
    expect(failure.cause).toBeUndefined();
    expect(f.port.prepareOpen).toHaveBeenCalledOnce();
    expect(f.port.open).not.toHaveBeenCalled();
    expect(await f.route()).toBeUndefined();
  });

  it("keeps the neutral message when the owner or host side fails untyped", async () => {
    const f = await setup();
    f.port.open.mockRejectedValue(new Error("ended"));
    const failure = await failSpawn(f);
    expect(failure.message).toMatch(/could not be confirmed, so no second terminal/u);
    expect(failure.message).not.toMatch(/inside bigbud/u);
  });

  it("keeps the neutral message when preparing the terminal fails untyped", async () => {
    const f = await setup();
    f.port.prepareOpen.mockRejectedValue(new Error("not prepared on this SSH connection"));
    const failure = await failSpawn(f);
    expect(failure.message).toMatch(/could not be confirmed/u);
    expect(f.port.open).not.toHaveBeenCalled();
  });

  it("logs only identifier-shaped facts and a file:line, never a message or a path", () => {
    const leaky = new Error("spawn failed\n   at /Users/jane/secret project/key.pem");
    leaky.name = "Error: with spaces";
    Object.assign(leaky, { code: "/Users/jane" });
    const facts = nativeSpawnFailureFacts(leaky);
    expect(JSON.stringify(facts)).not.toMatch(/jane|secret|key\.pem|spawn failed/u);
    expect(facts?.name).toBeUndefined();
    expect(facts?.code).toBeUndefined();
    expect(facts?.at).toMatch(/^[\w.-]+:\d+:\d+$/u);

    const coded = Object.assign(new TypeError("x"), { code: "ERR_INVALID" });
    expect(nativeSpawnFailureFacts(coded)).toMatchObject({
      name: "TypeError",
      code: "ERR_INVALID",
    });
    expect(nativeSpawnFailureFacts("text")).toEqual({});
  });
});
