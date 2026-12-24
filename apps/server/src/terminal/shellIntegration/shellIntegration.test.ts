import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { fishScript } from "./shellIntegration.fish.ts";
import { bashScript, zshEnvScript } from "./shellIntegration.posix.ts";
import {
  installShellIntegration,
  remoteAgentHookFiles,
  remoteShellIntegrationFiles,
  shellIntegrationEnv,
  shellIntegrationEnvIsStable,
  shellIntegrationRoot,
} from "./shellIntegration.ts";

const scripts = {
  zsh: zshEnvScript(),
  bash: bashScript(". '/x/bash/bigbud.bash'"),
  fish: fishScript(),
};

describe("pane shell integration scripts", () => {
  it.each(Object.entries(scripts))(
    "%s emits only OSC 133 A/C/D, tags its new markers and never touches the prompt",
    (_, script) => {
      const markers = [...script.matchAll(/033\]133;([A-Z])/g)].map((match) => match[1]);
      expect(new Set(markers)).toEqual(new Set(["A", "C", "D"]));
      expect(script).not.toMatch(/033\]133;[AC];(?!bb=1;)/);
      expect(script).not.toMatch(/\b(PS1|PROMPT|RPROMPT|fish_prompt)\s*=/);
      expect(script).not.toMatch(/function fish_prompt/);
    },
  );

  it.each(Object.entries(scripts))(
    "%s skips shells that already run a known integration",
    (_, script) => {
      expect(script).toContain("ITERM_SHELL_INTEGRATION_INSTALLED");
      expect(script).toContain("VSCODE_SHELL_INTEGRATION");
    },
  );

  it("zsh restores the user's ZDOTDIR before reading any user file", () => {
    const zsh = scripts.zsh;
    expect(zsh.indexOf('ZDOTDIR="$BIGBUD_ZSH_ZDOTDIR"')).toBeLessThan(zsh.indexOf("source"));
    expect(zsh).toContain("precmd_functions=(__bigbud_precmd $precmd_functions)");
  });

  it("keeps the 240-byte default cut for callers that pass no limit", () => {
    expect(scripts.zsh).toContain('max="${2:-240}"');
    expect(scripts.bash).toContain('__bigbud_urlencode "$BASH_COMMAND"\n');
  });

  it("bash marks the first prompt before arming the DEBUG trap", () => {
    const bash = scripts.bash;
    const armed = bash.indexOf("trap '__bigbud_preexec' DEBUG");
    expect(bash.lastIndexOf("__bigbud_prompt_mark", armed)).toBeGreaterThan(
      bash.indexOf('if [[ -n "$__bigbud_trap" ]]'),
    );
  });

  it("bash never replaces an existing DEBUG trap or bash-preexec", () => {
    expect(scripts.bash).toContain('[[ -z "$(trap -p DEBUG)" && -z "$__bp_imported" ]]');
  });

  it("agent wrappers respect existing user functions and the hooks setting", () => {
    for (const script of [scripts.zsh, scripts.bash]) {
      expect(script).toMatch(/if ! (\(\( \$\{\+functions\[claude\]\} \)\)|declare -F claude)/);
      expect(script).toContain('command claude --settings "$BIGBUD_CLAUDE_HOOKS" "$@"');
      expect(script).toContain('command claude "$@"');
      expect(script).toContain("notify[[:space:]]*=");
    }
    expect(scripts.fish).toContain("if not functions -q claude");
  });
});

describe("remote integration files", () => {
  it("ship the tagged markers to remote agents and the Direct SSH hook relay", () => {
    const decoder = new TextDecoder();
    const files = new Map(
      remoteAgentHookFiles().map((file) => [file.relativePath, decoder.decode(file.content)]),
    );
    for (const name of ["zsh/.zshenv", "bash/bigbud.bash", "fish/fish/vendor_conf.d/bigbud.fish"])
      expect(files.get(name)).toContain("133;A;bb=1");
  });

  it("send only the shell scripts when agent hooks are off", () => {
    const paths = remoteShellIntegrationFiles().map((file) => file.relativePath);
    expect(paths).toEqual(expect.arrayContaining(["zsh/.zshenv", "bash/bigbud.bash"]));
    expect(paths.every((relative) => /^(zsh|bash|fish)\//.test(relative))).toBe(true);
    expect(paths.length).toBeLessThan(remoteAgentHookFiles().length);
  });
});

describe("installShellIntegration and shellIntegrationEnv", () => {
  it("installs content-addressed files and builds env without losing user values", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "bigbud-si-"));
    try {
      const files = await installShellIntegration(root);
      const again = await installShellIntegration(root);
      expect(again.dir).toBe(files.dir);
      const hooks = JSON.parse(await readFile(path.join(files.dir, "claude-hooks.json"), "utf8"));
      expect(hooks.hooks.Stop[0].hooks[0].command).toContain("terminalSequence");
      expect((await stat(path.join(files.dir, "codex-notify.sh"))).mode & 0o111).not.toBe(0);

      const env = shellIntegrationEnv(
        files,
        { ZDOTDIR: "/home/me/zsh", PROMPT_COMMAND: "history -a", XDG_DATA_DIRS: "/opt/share" },
        true,
      );
      expect(env.ZDOTDIR).toBe(path.join(files.dir, "zsh"));
      expect(env.BIGBUD_ZSH_ZDOTDIR).toBe("/home/me/zsh");
      expect(env.PROMPT_COMMAND).toBe(`${files.bootstrap}\nhistory -a`);
      expect(env.XDG_DATA_DIRS).toBe(`${path.join(files.dir, "fish")}:/opt/share`);
      expect(env.BIGBUD_TERMINAL_AGENT_HOOKS).toBe("1");
      expect(env.BIGBUD_CODEX_NOTIFY).toContain("codex-notify.sh");

      const off = shellIntegrationEnv(files, {}, false);
      expect(off.BIGBUD_TERMINAL_AGENT_HOOKS).toBeUndefined();
      expect(off.BIGBUD_ZSH_ZDOTDIR).toBeUndefined();
      expect(off.PROMPT_COMMAND).toBe(files.bootstrap);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("hook paths live under <stateDir> and stay identical when a later backend reinstalls", async () => {
    const stateDir = await mkdtemp(path.join(tmpdir(), "bigbud-si-state-"));
    try {
      const files = await installShellIntegration(shellIntegrationRoot(stateDir));
      const env = shellIntegrationEnv(files, {}, true);
      expect(shellIntegrationEnvIsStable(env, stateDir)).toBe(true);
      // A restarted backend installs the same content-addressed version at the same path.
      const again = shellIntegrationEnv(
        await installShellIntegration(shellIntegrationRoot(stateDir)),
        {},
        true,
      );
      expect(again).toEqual(env);
      expect(shellIntegrationEnvIsStable(env, path.join(stateDir, "other"))).toBe(false);
      expect(shellIntegrationEnvIsStable({}, stateDir)).toBe(true);
      expect(
        shellIntegrationEnvIsStable({ ...env, BIGBUD_CLAUDE_HOOKS: "/tmp/x.json" }, stateDir),
      ).toBe(false);
    } finally {
      await rm(stateDir, { recursive: true, force: true });
    }
  });
});
