import { expect, it, vi } from "vitest";
import { createTerminalHookClaudeTitleLookup } from "./terminalHookClaudeTitle.ts";

const binding = {
  sessionId: "33333333-3333-4333-8333-333333333333",
  cwd: process.cwd(),
  isCurrent: () => true,
};

it("looks up only a bound session and never uses a prompt-derived summary", async () => {
  const read = vi.fn(async () => ({ customTitle: "  Named session  ", summary: "private prompt" }));
  const lookup = createTerminalHookClaudeTitleLookup(read);
  expect(await lookup({ ...binding, sessionId: "../invalid" })).toBeUndefined();
  expect(await lookup({ ...binding, isCurrent: () => false })).toBeUndefined();
  expect(await lookup(binding)).toBe("Named session");
  expect(read).toHaveBeenCalledExactlyOnceWith(binding.sessionId, { dir: binding.cwd });
  const unnamed = createTerminalHookClaudeTitleLookup(async () => ({
    customTitle: "",
    summary: "private prompt",
  }));
  expect(await unnamed(binding)).toBeUndefined();
});

it("falls back on timeout without piling up reads and discards stale results", async () => {
  const deferred = Promise.withResolvers<{ customTitle: string }>();
  const read = vi.fn(() => deferred.promise);
  const lookup = createTerminalHookClaudeTitleLookup(read, 5);
  expect(await lookup(binding)).toBeUndefined();
  expect(await lookup(binding)).toBeUndefined();
  expect(read).toHaveBeenCalledTimes(1);
  deferred.resolve({ customTitle: "Late" });
  await deferred.promise;
  let current = true;
  const staleLookup = createTerminalHookClaudeTitleLookup(async () => {
    current = false;
    return { customTitle: "Stale" };
  });
  expect(await staleLookup({ ...binding, isCurrent: () => current })).toBeUndefined();
});
