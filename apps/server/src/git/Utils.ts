/**
 * Shared utilities for text generation layers (Codex, Claude, etc.).
 *
 * @module textGenerationUtils
 */
import { Effect, FileSystem, Schema } from "effect";

import { TextGenerationError } from "@bigbud/contracts";

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** Regex matching YAML frontmatter at the start of a skill file. */
const SKILL_FRONTMATTER_REGEX = /^---\s*\n([\s\S]*?)\n---\s*(?:\n|$)/;

export function isGitRepository(cwd: string): boolean {
  return existsSync(join(cwd, ".git"));
}

/** Remove YAML frontmatter from a skill file's markdown body. */
export function stripSkillFrontmatter(content: string): string {
  return content.replace(SKILL_FRONTMATTER_REGEX, "").trim();
}

/** Candidate paths to look for a named bundled skill. */
export function skillPromptPaths(skillName: string): ReadonlyArray<string> {
  const bundledSkillsDir = process.env.BIGBUD_BUNDLED_SKILLS_DIR?.trim();
  return [
    ...(bundledSkillsDir ? [join(bundledSkillsDir, skillName, "SKILL.md")] : []),
    join(homedir(), ".bigbud/skills", skillName, "SKILL.md"),
  ];
}

/**
 * Load a bundled skill prompt from the packaged skills directory or
 * `~/.bigbud/skills/`.
 *
 * Returns the markdown body with frontmatter stripped, or `null` if the skill
 * file cannot be read.
 */
export function loadSkillPrompt(input: {
  skillName: string;
  fileSystem: FileSystem.FileSystem;
}): Effect.Effect<string | null> {
  return Effect.gen(function* () {
    for (const filePath of skillPromptPaths(input.skillName)) {
      const content = yield* input.fileSystem.readFileString(filePath).pipe(
        Effect.map((text) => stripSkillFrontmatter(text)),
        Effect.catch(() => Effect.succeed(null)),
      );
      if (content !== null) {
        return content;
      }
    }

    return null;
  });
}

/** Convert an Effect Schema to a flat JSON Schema object, inlining `$defs` when present. */
export function toJsonSchemaObject(schema: Schema.Top): unknown {
  const document = Schema.toJsonSchemaDocument(schema);
  if (document.definitions && Object.keys(document.definitions).length > 0) {
    return { ...document.schema, $defs: document.definitions };
  }
  return document.schema;
}

/**
 * OpenAI strict structured output (Codex) refuses an object schema unless it is closed with
 * `additionalProperties: false`; Effect emits `true` for a struct. Closes every object that
 * lists its properties, at any depth; records keep their value schema.
 */
export function closeJsonSchemaObjects(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(closeJsonSchemaObjects);
  if (typeof schema !== "object" || schema === null) return schema;
  const closed: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema)) closed[key] = closeJsonSchemaObjects(value);
  if (closed.type === "object" && "properties" in closed) closed.additionalProperties = false;
  return closed;
}

/** Truncate a text section to `maxChars`, appending a `[truncated]` marker when needed. */
export function limitSection(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  const truncated = value.slice(0, maxChars);
  return `${truncated}\n\n[truncated]`;
}

/** Normalise a raw commit subject to imperative-mood, ≤72 chars, no trailing period. */
export function sanitizeCommitSubject(raw: string): string {
  const singleLine = raw.trim().split(/\r?\n/g)[0]?.trim() ?? "";
  const withoutTrailingPeriod = singleLine.replace(/[.]+$/g, "").trim();
  if (withoutTrailingPeriod.length === 0) {
    return "Update project files";
  }

  if (withoutTrailingPeriod.length <= 72) {
    return withoutTrailingPeriod;
  }
  return withoutTrailingPeriod.slice(0, 72).trimEnd();
}

/** Normalise a raw PR title to a single line with a sensible fallback. */
export function sanitizePrTitle(raw: string): string {
  const singleLine = raw.trim().split(/\r?\n/g)[0]?.trim() ?? "";
  if (singleLine.length > 0) {
    return singleLine;
  }
  return "Update project changes";
}

/** Normalise a raw thread title to a compact single-line sidebar-safe label. */
export function sanitizeThreadTitle(raw: string): string {
  const normalized = raw
    .trim()
    .split(/\r?\n/g)[0]
    ?.trim()
    .replace(/^['"`]+|['"`]+$/g, "")
    .trim()
    .replace(/\s+/g, " ");

  if (!normalized || normalized.trim().length === 0) {
    return "New thread";
  }

  if (normalized.length <= 50) {
    return normalized;
  }

  return `${normalized.slice(0, 47).trimEnd()}...`;
}

/** Normalise a raw elevator summary to a single line with a strict 150-char cap. */
export function sanitizeElevatorSummary(raw: string): string {
  const normalized = raw
    .trim()
    .split(/\r?\n/g)[0]
    ?.trim()
    .replace(/^['"`]+|['"`]+$/g, "")
    .trim()
    .replace(/\s+/g, " ");

  if (!normalized || normalized.trim().length === 0) {
    return "";
  }

  if (normalized.length <= 150) {
    return normalized;
  }

  return `${normalized.slice(0, 147).trimEnd()}...`;
}

/** CLI name to human-readable label, e.g. "codex" → "Codex CLI (`codex`)" */
function cliLabel(cliName: string): string {
  const capitalized = cliName.charAt(0).toUpperCase() + cliName.slice(1);
  return `${capitalized} CLI (\`${cliName}\`)`;
}

/**
 * Normalize an unknown error from a CLI text generation process into a
 * typed `TextGenerationError`. Parameterized by CLI name so both Codex
 * and Claude (and future providers) can share the same logic.
 */
export function normalizeCliError(
  cliName: string,
  operation: string,
  error: unknown,
  fallback: string,
): TextGenerationError {
  if (Schema.is(TextGenerationError)(error)) {
    return error;
  }

  if (error instanceof Error) {
    const lower = error.message.toLowerCase();
    if (
      error.message.includes(`Command not found: ${cliName}`) ||
      lower.includes(`spawn ${cliName}`) ||
      lower.includes("enoent")
    ) {
      return new TextGenerationError({
        operation,
        detail: `${cliLabel(cliName)} is required but not available on PATH.`,
        cause: error,
      });
    }
    return new TextGenerationError({
      operation,
      detail: `${fallback}: ${error.message}`,
      cause: error,
    });
  }

  return new TextGenerationError({
    operation,
    detail: fallback,
    cause: error,
  });
}
