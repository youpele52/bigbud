import { expect, it } from "vitest";
import { terminalHookProviderLaunch } from "./terminalHookProviderLaunch.ts";

const registration = (launchArgs: string[] | null) => ({
  capability: "a".repeat(64),
  hookEnvironment: {
    BIGBUD_TERMINAL_HOOK_CALLBACK_SOCKET: "/private/hook.sock",
    BIGBUD_TERMINAL_HOOK_TOKEN: "a".repeat(64),
    BIGBUD_TERMINAL_HOOK_PANE: "1",
    BIGBUD_TERMINAL_HOOK_LAUNCH: "2",
  },
  launchArgs,
});

it("prepares exact child args and does not mutate the inherited environment", () => {
  const env = {
    PATH: "/bin",
    BIGBUD_TERMINAL_HOOK_TOKEN: "old",
    BIGBUD_TERMINAL_HOOK_UNUSED: "old",
  };
  const native = registration(["--settings", '{"hooks":{}}', "--resume", "a b"]);
  const launch = terminalHookProviderLaunch("/bin/claude", ["--resume", "a b"], env, native);
  expect(launch?.args).toEqual(["--settings", '{"hooks":{}}', "--resume", "a b"]);
  expect(launch?.env).toEqual({ PATH: "/bin", ...native.hookEnvironment });
  expect(env.BIGBUD_TERMINAL_HOOK_TOKEN).toBe("old");
  expect(JSON.stringify(launch?.args)).not.toContain(native.capability);
});

it("accepts a Codex prefix but never a changed or missing user argv", () => {
  const codex = registration(["-c", "hooks.Stop=[]", "-c", "notify=[]", "exec", "x"]);
  expect(terminalHookProviderLaunch("/bin/codex", ["exec", "x"], {}, codex)?.args).toEqual(
    codex.launchArgs,
  );
  expect(terminalHookProviderLaunch("/bin/codex", ["exec", "y"], {}, codex)).toBeUndefined();
  expect(terminalHookProviderLaunch("codex", ["exec", "x"], {}, codex)).toBeUndefined();
  expect(terminalHookProviderLaunch("/bin/codex", [], {}, registration(null))).toBeUndefined();
  expect(terminalHookProviderLaunch("/bin/codex", ["x"], {}, registration(["x"]))).toBeUndefined();
});
