import { expect, it } from "vitest";
import { powershellIntegrationArgs, powershellScript } from "./shellIntegration.powershell.ts";

it("loads the integration only into default PowerShell launches", () => {
  const file = String.raw`C:\Users\o'neil\bigbud\powershell\bigbud.ps1`;
  expect(
    powershellIntegrationArgs(
      String.raw`C:\Program Files\PowerShell\7\pwsh.exe`,
      ["-NoLogo"],
      file,
    ),
  ).toEqual([
    "-NoLogo",
    "-NoExit",
    "-Command",
    String.raw`. 'C:\Users\o''neil\bigbud\powershell\bigbud.ps1'`,
  ]);
  expect(powershellIntegrationArgs("powershell", undefined, file)?.at(-1)).toContain("bigbud.ps1");
  expect(powershellIntegrationArgs("pwsh.exe", ["-File", "x.ps1"], file)).toBeUndefined();
  expect(powershellIntegrationArgs("pwsh.exe", ["-c", "dir"], file)).toBeUndefined();
  expect(powershellIntegrationArgs("cmd.exe", [], file)).toBeUndefined();
  expect(powershellIntegrationArgs("pwsh.exe", [], undefined)).toBeUndefined();
});

it("defines every wrapper only when the user has none and never without a registration", () => {
  const script = powershellScript();
  for (const name of ["claude", "codex", "copilot", "opencode", "omp", "pi"])
    expect(script).toContain(`function global:${name} { __bigbud_agent_launch '${name}'`);
  expect(script).toContain("$env:BIGBUD_TERMINAL_LAUNCH_TOKEN");
  expect(script).toContain('"--terminal-launch-$Name"');
});
