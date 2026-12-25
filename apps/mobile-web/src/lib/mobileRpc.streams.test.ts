import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { describe, expect, it, vi } from "vitest";

import type { MobileRpcProtocolClient } from "./mobileRpc.protocol";
import type { MobileRpcRuntime } from "./mobileRpc.requests";
import { runOptionalProtocolStream, runProtocolStream } from "./mobileRpc.streams";

const runtime = { runCallback: Effect.runCallback } as unknown as MobileRpcRuntime;
const client = Effect.succeed({} as MobileRpcProtocolClient);

const attempt = <E>(stream: Stream.Stream<number, E>) => ({
  tag: "test.method",
  open: () => stream,
  onItem: vi.fn<(item: number) => void>(),
  onExit: vi.fn<() => void>(),
  onUnsupported: vi.fn<() => void>(),
});

describe("mobile protocol stream attempts", () => {
  it("delivers items and ends quietly on failure", async () => {
    const input = attempt(Stream.make(1, 2).pipe(Stream.concat(Stream.fail("x"))));
    runProtocolStream(runtime, client, input);
    await vi.waitFor(() => expect(input.onExit).toHaveBeenCalledOnce());
    expect(input.onItem.mock.calls).toEqual([[1], [2]]);
  });

  it("marks the close expected only for the server's unknown-tag defect", async () => {
    const markExpectedClose = vi.fn();
    const unsupported = attempt(Stream.die("Unknown request tag: test.method"));
    runOptionalProtocolStream(runtime, client, unsupported, markExpectedClose);
    await vi.waitFor(() => expect(unsupported.onExit).toHaveBeenCalledOnce());
    expect(markExpectedClose).toHaveBeenCalledOnce();
    expect(unsupported.onUnsupported).toHaveBeenCalledOnce();

    const other = attempt(Stream.die("boom"));
    runOptionalProtocolStream(runtime, client, other, markExpectedClose);
    await vi.waitFor(() => expect(other.onExit).toHaveBeenCalledOnce());
    expect(markExpectedClose).toHaveBeenCalledOnce();
    expect(other.onUnsupported).not.toHaveBeenCalled();
  });
});
