import { PROVIDER_DISPLAY_NAMES } from "@bigbud/contracts/constants/provider.constant.ts";
import type { TerminalOnlyAgentKind } from "@bigbud/contracts/constants/terminal.constant.ts";
import type { ProviderKind } from "@bigbud/contracts/orchestration/orchestration.provider.ts";
import type { TerminalAgentIdentity } from "@bigbud/contracts/workspace/terminal.agentIdentity.ts";

/** Shared terminal recognition metadata; terminal-only agents need no native ProviderKind. */
export interface TerminalAgentDescriptor extends TerminalAgentIdentity {
  readonly provider?: ProviderKind;
  readonly executables?: ReadonlyArray<string>;
  /**
   * Basename prefixes for versioned native binaries whose exact name carries
   * a release suffix (e.g. Muse's launcher execs `muse-bin-<version>`).
   */
  readonly executablePrefixes?: ReadonlyArray<string>;
  readonly scriptPaths?: ReadonlyArray<string>;
  /** Literal, distinctive native title prefixes, including their separating whitespace. */
  readonly titlePrefixes?: ReadonlyArray<string>;
  /** Recognised for the terminal logo only; its titles are never task evidence for thread names. */
  readonly logoOnly?: true;
}

function providerAgent(
  provider: ProviderKind,
  metadata: Omit<TerminalAgentDescriptor, "id" | "names" | "provider"> & {
    readonly aliases?: ReadonlyArray<string>;
  },
): TerminalAgentDescriptor {
  const { aliases = [], ...recognition } = metadata;
  return {
    id: provider,
    provider,
    names: [PROVIDER_DISPLAY_NAMES[provider], ...aliases],
    ...recognition,
  };
}

// This is the extension boundary for trusted, shipped terminal adapters. Names are
// literal native labels, not arbitrary user-defined process names or title patterns.
export const TERMINAL_AGENTS: ReadonlyArray<TerminalAgentDescriptor> = [
  // Preserve the detector's existing interpreter-wrapper precedence.
  providerAgent("ohMyPi", {
    aliases: ["OMP"],
    executables: ["omp"],
    scriptPaths: ["/@oh-my-pi/pi-coding-agent/"],
  }),
  providerAgent("pi", { executables: ["pi"], scriptPaths: ["/pi-coding-agent/"] }),
  // Grok Build (kind `cursor`): Grok's installer links grok, agent, gork and cursor-agent to its
  // agent-host binary; the legacy Cursor CLI still runs as cursor-agent/agent.
  providerAgent("cursor", {
    aliases: ["Cursor", "Cursor Agent"],
    executables: ["cursor-agent", "agent", "grok", "gork", "agent-host"],
    scriptPaths: ["/cursor-agent/", "/.grok/"],
  }),
  providerAgent("claudeAgent", {
    aliases: ["Claude Code"],
    executables: ["claude"],
    scriptPaths: ["/@anthropic-ai/claude-code/"],
    titlePrefixes: ["✳ ", "✻ ", "✽ ", "✶ ", "✢ ", "✦ "],
  }),
  providerAgent("opencode", {
    aliases: ["OC"],
    executables: ["opencode", "opencode2"],
    scriptPaths: ["/@opencode-ai/opencode/"],
  }),
  providerAgent("codex", { executables: ["codex"], scriptPaths: ["/@openai/codex/"] }),
  providerAgent("copilot", { executables: ["copilot"] }),
  // `muse` is a bash launcher that execs the versioned native binary
  // `muse-bin-<version>`; the steady-state process never carries the bare name.
  providerAgent("muse", { executables: ["muse"], executablePrefixes: ["muse-bin-"] }),
  providerAgent("devin", { executables: ["devin", "devin-cli"] }),
  providerAgent("antigravity", { aliases: ["Antigravity CLI"], executables: ["agy"] }),
  { id: "gemini", names: ["Gemini", "Gemini CLI"], executables: ["gemini"] },
  { id: "aider", names: ["Aider"], executables: ["aider"] },
  { id: "goose", names: ["Goose"], executables: ["goose"] },
  { id: "amp", names: ["Amp"], executables: ["amp"] },
  { id: "droid", names: ["Droid"], executables: ["droid"] },
  { id: "qwen", names: ["Qwen", "Qwen Code"], executables: ["qwen"] },
  { id: "crush", names: ["Crush"], executables: ["crush"] },
  { id: "deepseek-build", names: ["DeepSeek Build"] },
  // herdr hosts agents rather than being one, so it only lends the terminal its logo.
  {
    id: "herdr" satisfies TerminalOnlyAgentKind,
    names: ["herdr"],
    executables: ["herdr"],
    logoOnly: true,
  },
];

/** Native foreground events already carry detector evidence; display names alone do not create it. */
export function terminalAgentForProvider(
  provider: ProviderKind,
  agents: ReadonlyArray<TerminalAgentDescriptor> = TERMINAL_AGENTS,
): TerminalAgentIdentity {
  const agent = agents.find((candidate) => candidate.provider === provider);
  return agent
    ? { id: agent.id, names: agent.names }
    : {
        id: provider,
        names: [PROVIDER_DISPLAY_NAMES[provider]],
      };
}
