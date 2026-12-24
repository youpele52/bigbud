import * as OS from "node:os";

import { grokHomeDirectory } from "@bigbud/shared/grokHome";
import type { Path } from "effect";

import type { DiscoveryFileDescriptor } from "./DiscoveryRegistry.descriptors.ts";

/**
 * File-based discovery roots for the ACP CLI providers (Cursor, Devin, Antigravity).
 * Missing or empty roots yield no entries; the registry never treats them as errors.
 */
export function buildAcpDiscoveryFileDescriptors(input: {
  readonly path: Path.Path;
  readonly cwd: string;
}): ReadonlyArray<DiscoveryFileDescriptor> {
  // Grok Build (the cursor provider's newer host) keeps its own skills in `.grok/skills`.
  const grokHome = grokHomeDirectory(OS.homedir());
  return [
    {
      provider: "cursor",
      kind: "skill",
      source: "project",
      path: input.path.join(input.cwd, ".grok/skills"),
    },
    {
      provider: "cursor",
      kind: "skill",
      source: "user",
      path: input.path.join(grokHome, "skills"),
    },
    {
      provider: "cursor",
      kind: "skill",
      source: "project",
      path: input.path.join(input.cwd, ".cursor/skills"),
    },
    {
      provider: "cursor",
      kind: "skill",
      source: "project",
      path: input.path.join(input.cwd, ".cursor/skills-cursor"),
    },
    {
      provider: "cursor",
      kind: "skill",
      source: "project",
      path: input.path.join(input.cwd, ".agents/skills"),
    },
    {
      provider: "cursor",
      kind: "skill",
      source: "project",
      path: input.path.join(input.cwd, ".claude/skills"),
    },
    {
      provider: "cursor",
      kind: "skill",
      source: "project",
      path: input.path.join(input.cwd, ".codex/skills"),
    },
    {
      provider: "cursor",
      kind: "skill",
      source: "user",
      path: input.path.join(OS.homedir(), ".cursor/skills"),
    },
    {
      provider: "cursor",
      kind: "skill",
      source: "user",
      path: input.path.join(OS.homedir(), ".cursor/skills-cursor"),
    },
    {
      provider: "cursor",
      kind: "skill",
      source: "user",
      path: input.path.join(OS.homedir(), ".agents/skills"),
    },
    {
      provider: "cursor",
      kind: "skill",
      source: "user",
      path: input.path.join(OS.homedir(), ".claude/skills"),
    },
    {
      provider: "cursor",
      kind: "skill",
      source: "user",
      path: input.path.join(OS.homedir(), ".codex/skills"),
    },
    {
      provider: "devin",
      kind: "agent",
      source: "project",
      path: input.path.join(input.cwd, ".devin/agents"),
    },
    {
      provider: "devin",
      kind: "agent",
      source: "user",
      path: input.path.join(OS.homedir(), ".config/devin/agents"),
    },
    {
      provider: "devin",
      kind: "skill",
      source: "project",
      path: input.path.join(input.cwd, ".devin/skills"),
    },
    {
      provider: "devin",
      kind: "skill",
      source: "project",
      path: input.path.join(input.cwd, ".agents/skills"),
    },
    {
      provider: "devin",
      kind: "skill",
      source: "user",
      path: input.path.join(OS.homedir(), ".config/devin/skills"),
    },
    {
      provider: "devin",
      kind: "skill",
      source: "user",
      path: input.path.join(OS.homedir(), ".agents/skills"),
    },
    ...buildAntigravityDiscoveryFileDescriptors(input),
  ] satisfies ReadonlyArray<DiscoveryFileDescriptor>;
}

/**
 * Antigravity (`agy`) skill roots, per D7 and Phase 0 gate G12
 * (docs/validation/antigravity-acp-qualification-2026-12-21.md). Project `.gemini/skills` is
 * not listed because agy 1.6.1 does not load it in bigbud's private profile, and
 * `~/.agents/skills` is not a global agy root unless a user `skills.json` lists it.
 */
export function buildAntigravityDiscoveryFileDescriptors(input: {
  readonly path: Path.Path;
  readonly cwd: string;
}): ReadonlyArray<DiscoveryFileDescriptor> {
  return [
    {
      provider: "antigravity",
      kind: "skill",
      source: "project",
      path: input.path.join(input.cwd, ".agents/skills"),
    },
    {
      provider: "antigravity",
      kind: "skill",
      source: "project",
      path: input.path.join(input.cwd, ".agent/skills"),
    },
    {
      provider: "antigravity",
      kind: "skill",
      source: "user",
      path: input.path.join(OS.homedir(), ".gemini/config/skills"),
    },
    {
      provider: "antigravity",
      kind: "skill",
      source: "user",
      path: input.path.join(OS.homedir(), ".gemini/antigravity-cli/skills"),
    },
  ] satisfies ReadonlyArray<DiscoveryFileDescriptor>;
}
