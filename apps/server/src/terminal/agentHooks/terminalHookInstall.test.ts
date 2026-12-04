import { expect, it } from "vitest";
import { runTerminalHookInstall } from "./terminalHookInstall.ts";

it("reports unavailable without a native helper and never guesses a status", async () => {
  expect(await runTerminalHookInstall({ provider: "copilot", action: "status" }, "")).toEqual({
    provider: "copilot",
    status: "unavailable",
  });
  const calls: string[][] = [];
  const result = await runTerminalHookInstall(
    { provider: "copilot", action: "install" },
    "/native",
    async (_executable, args) => {
      calls.push([...args]);
      return '{"provider":"copilot","status":"installed","path":"/h/bigbud-terminal.json"}\n';
    },
  );
  expect(calls).toEqual([["--terminal-hook-install", "copilot", "install"]]);
  expect(result).toEqual({
    provider: "copilot",
    status: "installed",
    path: "/h/bigbud-terminal.json",
  });
  await expect(
    runTerminalHookInstall({ provider: "copilot", action: "status" }, "/native", async () => "{}"),
  ).rejects.toMatchObject({ _tag: "TerminalAgentHookInstallError" });
  await expect(
    runTerminalHookInstall({ provider: "copilot", action: "status" }, "/native", async () => {
      throw new Error("exit 1");
    }),
  ).rejects.toMatchObject({ _tag: "TerminalAgentHookInstallError" });
});
