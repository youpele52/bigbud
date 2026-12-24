import { expect, it } from "vitest";
import {
  terminalHelperEnv,
  terminalHelperHandle,
  verifyTerminalHelper,
} from "./terminalHelper.adapter.ts";

const capabilities = [
  "terminal.workspace-bind",
  "terminal.pty",
  "terminal.pty-inventory",
  "terminal.pty-detach",
  "terminal.screen",
  "terminal.pty-input-reconcile",
].map((name) => ({ name, major: 1, minor: 0 }));
const hello = { agentEpoch: "first", capabilities };
it("binds UTF-8 paths in the helper namespace without inherited state overrides", () => {
  expect(terminalHelperHandle("/tmp/λ")).toBe("terminal-root-7c5cfc8f232eef5e2e0fc4a64ccfb14b");
  expect(terminalHelperEnv("/private").HOME).toBe("/private");
  expect(terminalHelperEnv("/private")).not.toHaveProperty("BIGBUD_AGENT_STATE_DIR");
});
it("requires the original nonempty epoch", () => {
  expect(verifyTerminalHelper(hello, "first")).toBe("first");
  expect(() => verifyTerminalHelper(hello, "second")).toThrow(/epoch/);
  expect(() => verifyTerminalHelper({ ...hello, agentEpoch: " " })).toThrow(/epoch/);
});
it.each(capabilities)("requires $name v1", (cap) => {
  const rest = capabilities.filter((c) => c !== cap);
  for (const claims of [rest, [...rest, { ...cap, major: 2 }]])
    expect(() => verifyTerminalHelper({ ...hello, capabilities: claims })).toThrow(/capabilities/);
});
it.each([
  "workspace.read",
  "process.run",
  "terminal.lifecycle",
  "terminal.local-launch",
  "terminal.workspace-bind",
])("rejects excess or duplicate %s", (name) => {
  expect(() =>
    verifyTerminalHelper({
      ...hello,
      capabilities: [...capabilities, { name, major: 1, minor: 0 }],
    }),
  ).toThrow(/capabilities/);
});
