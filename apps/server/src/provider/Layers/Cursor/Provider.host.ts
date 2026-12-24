/**
 * Which CLI the Grok Build provider (persisted kind `cursor`) is driving.
 *
 * Cursor's `agent` CLI was merged into Grok Build 2.0 (30 November 2026). Grok's installer and
 * `cursor-agent update --channel grok` repoint `agent`/`cursor-agent` at Grok's `agent-host`, so
 * the configured binary can change hosts without any bigbud setting changing. The legacy CLI
 * prints a bare `2026.11.22-e9042b2`; Grok prints `grok 2.0.25 (…) [unified]` (`--version`) and a
 * `2.x.y` `cliVersion` (`about --format json`). See
 * docs/plans/2026-12-23-cursor-grok-build-upgrade-plan.md (L5, L6, L11, L12).
 *
 * @module Cursor/Provider.host
 */
import * as nodeFs from "node:fs";

import { makeShellSafeCommand } from "@bigbud/shared/windowsShellCommand";
import { type Duration, Effect } from "effect";
import { ChildProcessSpawner } from "effect/process";

import { resolveCommandPath } from "../../../utils/commandPath.ts";
import { collectStreamAsString } from "../../providerSnapshot.ts";

export type CursorHost = "legacy-cursor" | "grok-unified";

/** Today's behaviour, kept whenever the host cannot be identified. */
export const DEFAULT_CURSOR_HOST: CursorHost = "legacy-cursor";
/** The legacy CLI answers `--version` in about 0.9-1.4 s cold; Grok in milliseconds. */
export const CURSOR_HOST_VERSION_TIMEOUT = "5 seconds";
const HOST_CACHE_LIMIT = 16;

/** `grok 2.0.25 (…) [unified]` from any Grok build, or a bare semver such as `about`'s `2.0.25`. */
const GROK_VERSION = /^\s*grok\s+v?\d+\.\d+\.\d+\b/i;
const BARE_SEMVER = /^\s*v?\d{1,3}\.\d+\.\d+\b/;
/** The legacy Cursor CLI's date versions: `2026.11.22-e9042b2` (or `2025.01.01`). */
const LEGACY_VERSION = /^\s*v?\d{4}\.\d{1,2}\.\d{1,2}(?:-[0-9a-f]+)?\b/i;

/** Reads `--version` output or `about`'s `cliVersion`; `undefined` when neither format matches. */
export function detectCursorHostFromVersion(
  text: string | null | undefined,
): CursorHost | undefined {
  const firstLine = text?.trim().split(/\r?\n/, 1)[0] ?? "";
  if (LEGACY_VERSION.test(firstLine)) return "legacy-cursor";
  if (GROK_VERSION.test(firstLine) || BARE_SEMVER.test(firstLine)) return "grok-unified";
  return undefined;
}

export function cursorHostLoginCommand(host: CursorHost): string {
  return host === "grok-unified" ? "grok login" : "agent login";
}

const hostCache = new Map<string, CursorHost>();

/** Realpath plus mtime, so a repointed `agent` link or an in-place update is detected. */
export function cursorHostCacheKey(
  binaryPath: string,
  resolve: (command: string) => string | null = (command) => resolveCommandPath(command),
): string | undefined {
  try {
    const resolved = resolve(binaryPath);
    if (!resolved) return undefined;
    const real = nodeFs.realpathSync(resolved);
    return `${real}\u0000${nodeFs.statSync(real).mtimeMs}`;
  } catch {
    return undefined;
  }
}

function rememberHost(key: string, host: CursorHost): void {
  if (hostCache.size >= HOST_CACHE_LIMIT) hostCache.clear();
  hostCache.set(key, host);
}

/**
 * Records a host the status probe already identified from `about` (plan review issue 3), so the
 * next session start for the same binary needs no `--version` process.
 */
export const rememberCursorHost = (binaryPath: string, host: CursorHost): Effect.Effect<void> =>
  Effect.sync(() => {
    const key = cursorHostCacheKey(binaryPath);
    if (key !== undefined) rememberHost(key, host);
  });

/** Test seam: forget every cached detection. */
export function clearCursorHostCache(): void {
  hostCache.clear();
}

const readVersionOutput = (
  binaryPath: string,
  spawner: ChildProcessSpawner.ChildProcessSpawner["Service"],
) =>
  Effect.gen(function* () {
    const child = yield* spawner.spawn(makeShellSafeCommand(binaryPath, ["--version"], {}));
    return yield* collectStreamAsString(child.stdout);
  }).pipe(Effect.scoped);

/**
 * Identifies the host behind `binaryPath` with `--version`. Never fails: an unreadable or unknown
 * answer keeps the legacy launch, and the spawn that follows reports any real problem.
 */
export const resolveCursorHost = (
  binaryPath: string,
  spawner: ChildProcessSpawner.ChildProcessSpawner["Service"],
  versionTimeout: Duration.Input = CURSOR_HOST_VERSION_TIMEOUT,
): Effect.Effect<CursorHost> =>
  Effect.gen(function* () {
    const key = yield* Effect.sync(() => cursorHostCacheKey(binaryPath));
    const cached = key === undefined ? undefined : hostCache.get(key);
    if (cached) return cached;
    const output = yield* readVersionOutput(binaryPath, spawner).pipe(
      Effect.timeout(versionTimeout),
      Effect.orElseSucceed(() => ""),
      // Detection must never break a session start, not even on a spawner defect.
      Effect.catchDefect(() => Effect.succeed("")),
    );
    const host = detectCursorHostFromVersion(output) ?? DEFAULT_CURSOR_HOST;
    // Cache the fallback too: an unreadable binary must not cost a probe on every start.
    if (key !== undefined) rememberHost(key, host);
    return host;
  }).pipe(Effect.withSpan("cursor-host-resolve"));
