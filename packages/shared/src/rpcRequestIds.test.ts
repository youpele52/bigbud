import { describe, expect, it } from "vitest";

import { nextRpcRequestId } from "./rpcRequestIds.ts";

describe("nextRpcRequestId", () => {
  it("returns distinct decimal-string ids that older servers accept", () => {
    const first = nextRpcRequestId();
    const second = nextRpcRequestId();

    expect(typeof first).toBe("string");
    expect(first).toMatch(/^\d+$/);
    expect(second).toMatch(/^\d+$/);
    expect(BigInt(second)).toBe(BigInt(first) + 1n);
  });
});
