import { describe, expect, it, vi } from "vitest";

vi.mock("../../rpc/nativeApi", () => ({ readNativeApi: () => undefined }));

import { worktreeInventoryOptions } from "./worktreeReactQuery";

describe("worktree inventory polling", () => {
  it("does not retry or keep polling a failed inventory", () => {
    const options = worktreeInventoryOptions("/", "ssh:host=dev-1&transport=direct-ssh");
    expect(options.retry).toBe(false);
    const interval = options.refetchInterval as (query: {
      state: { status: string };
    }) => number | false;
    expect(interval({ state: { status: "error" } })).toBe(false);
    expect(interval({ state: { status: "success" } })).toBe(30_000);
    expect(interval({ state: { status: "pending" } })).toBe(30_000);
  });
});
