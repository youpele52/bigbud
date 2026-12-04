import { Effect } from "effect";
import { expect, it, vi } from "vitest";
import {
  localTerminalHookLifecycle,
  startTerminalHookOwner,
} from "./terminalHookControl.runtime.ts";
import { resolveTerminalHookBinary } from "./terminalHookBinary.ts";

it("does not search the working directory or a developer override for a missing packaged helper", async () => {
  const packaged = {
    BIGBUD_DESKTOP_PACKAGED: "1",
    BIGBUD_TERMINAL_HOOKS_BINARY: "/untrusted/development",
  };
  expect(resolveTerminalHookBinary(packaged)).toBeUndefined();
  expect(
    resolveTerminalHookBinary({
      ...packaged,
      BIGBUD_LOCAL_WORKSPACE_AGENT_BINARY: "relative/helper",
    }),
  ).toBeUndefined();
  expect(await startTerminalHookOwner({ finished: () => Effect.void }, packaged)).toBeUndefined();
  expect(await startTerminalHookOwner({ finished: () => Effect.void }, {})).toBeUndefined();
  expect(resolveTerminalHookBinary({ BIGBUD_TERMINAL_HOOKS_BINARY: "/tmp/test-helper" })).toBe(
    "/tmp/test-helper",
  );
  expect(
    await startTerminalHookOwner(
      { finished: () => Effect.void },
      { BIGBUD_TERMINAL_HOOKS_ENABLED: "0", BIGBUD_TERMINAL_HOOKS_BINARY: "/tmp/test-helper" },
    ),
  ).toBeUndefined();
});

it("follows Settings for each new pane, coalesces startup and closes once", async () => {
  const binding = {
    runtimeGeneration: "g",
    threadId: "thread",
    terminalId: "pane",
    isCurrent: () => true,
  };
  const owner = {
    close: vi.fn(async () => {}),
    attach: vi.fn(async () => async () => {}),
    registerShell: vi.fn(async () => ({
      socketPath: "l",
      token: "token",
      launcherBinary: "agent",
      close: async () => {},
    })),
  };
  const start = vi.fn(async () => owner);
  let enabled = false;
  const runtime = localTerminalHookLifecycle(() => enabled, start);
  await runtime.attach(binding);
  await expect(runtime.registerShell(binding)).rejects.toThrow("unavailable");
  expect(start).not.toHaveBeenCalled();
  enabled = true;
  await Promise.all([runtime.registerShell(binding), runtime.attach(binding)]);
  expect(start).toHaveBeenCalledTimes(1);
  expect(owner.registerShell).toHaveBeenCalledTimes(1);
  enabled = false;
  await runtime.attach(binding);
  expect(owner.attach).toHaveBeenCalledTimes(1);
  await Promise.all([runtime.close(), runtime.close()]);
  expect(owner.close).toHaveBeenCalledTimes(1);
});
