/**
 * Local token usage from Grok Build 2.x, which now runs bigbud's "cursor" provider (Cursor's
 * CLI became Grok Build on 30 November 2026). Each session keeps
 * `$GROK_HOME/agent-host/sessions/<id>/usage.json` (default `~/.grok`): one pretty-printed
 * JSON document with a `turns` list. A turn carries `turnId`, `endedAt` and per-model
 * `modelUsage` counters. As seen in agent-host 2.0.25, `totalTokens` equals input plus
 * output, so cache reads and writes are subsets of input. A session without a turn has no file.
 *
 * @module externalUsage.grok
 */
import { createHash } from "node:crypto";
import type { Dirent } from "node:fs";
import * as FS from "node:fs/promises";
import * as Path from "node:path";

import { grokHomeDirectory } from "@bigbud/shared/grokHome";

import { safeReadUsageFile } from "./externalUsage.sources.read.ts";
import { makeExternalUsageRecord, type ExternalUsageRecord } from "./externalUsage.record.ts";

/** bigbud's own status probes leave many turn-less sessions, so only files count toward this. */
const MAX_SESSION_DIRECTORIES = 20_000;
const MAX_FILES = 400;
const MAX_FILE_BYTES = 1_000_000;
const MAX_TOTAL_BYTES = 32_000_000;
const MAX_RECORDS = 50_000;

export interface GrokUsageScan {
  readonly records: ReadonlyArray<ExternalUsageRecord>;
  readonly partial: boolean;
  readonly detected: boolean;
}

function object(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export function grokSessionsRoot(home: string, grokHome = process.env.GROK_HOME): string {
  return Path.join(grokHomeDirectory(home, grokHome), "agent-host", "sessions");
}

/** One record per turn and model; `null` entries mark counters that could not be read. */
export function parseGrokUsageDocument(text: string): Array<ExternalUsageRecord | null> {
  let decoded: unknown;
  try {
    decoded = JSON.parse(text);
  } catch {
    return [null];
  }
  const document = object(decoded);
  const sessionId = typeof document?.sessionId === "string" ? document.sessionId : null;
  if (!document || !sessionId || !Array.isArray(document.turns)) return [null];
  const session = createHash("sha256").update(sessionId).digest("hex");
  return document.turns.flatMap((value, index) => {
    const turn = object(value);
    const models = object(turn?.modelUsage);
    if (!turn || !models) return [null];
    const turnId = typeof turn.turnId === "string" && turn.turnId ? turn.turnId : `#${index + 1}`;
    return Object.entries(models).map(([model, usageValue]) => {
      const usage = object(usageValue);
      const input = count(usage?.inputTokens);
      const output = count(usage?.outputTokens);
      const cacheRead = count(usage?.cachedReadTokens ?? 0);
      const cacheWrite = count(usage?.cacheCreationTokens ?? 0);
      const total = count(usage?.totalTokens);
      if (input === null || output === null || cacheRead === null || cacheWrite === null)
        return null;
      const overlap = cacheRead + cacheWrite > input;
      // Without a total there is nothing trustworthy to keep from inconsistent parts.
      if (overlap && total === null) return null;
      return makeExternalUsageRecord(
        `cursor:grok:${session}:${turnId}:${model}`,
        turn.endedAt,
        model,
        "cursor",
        overlap ? 0 : input - cacheRead - cacheWrite,
        output,
        cacheRead,
        cacheWrite,
        undefined,
        undefined,
        total === null ? undefined : { reportedTokens: total, forceUnclassified: overlap },
      );
    });
  });
}

/** Reads every session's `usage.json` under the Grok sessions folder, bounded like other sources. */
export async function scanGrokUsage(
  root: string,
  shouldContinue: () => boolean,
): Promise<GrokUsageScan> {
  let rootInfo;
  try {
    rootInfo = await FS.lstat(root);
  } catch {
    return { records: [], partial: false, detected: false };
  }
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink())
    return { records: [], partial: true, detected: true };
  let canonicalRoot: string;
  let entries: Dirent<string>[];
  try {
    canonicalRoot = await FS.realpath(root);
    entries = await FS.readdir(root, { withFileTypes: true, encoding: "utf8" });
  } catch {
    return { records: [], partial: true, detected: true };
  }
  if (canonicalRoot !== root) return { records: [], partial: true, detected: true };
  let partial = entries.length > MAX_SESSION_DIRECTORIES;
  // Newest sessions first, so the file limit drops the oldest usage rather than an arbitrary set.
  const files: Array<{ readonly path: string; readonly size: number; readonly mtimeMs: number }> =
    [];
  for (const entry of entries.slice(0, MAX_SESSION_DIRECTORIES)) {
    if (!shouldContinue()) return { records: [], partial: true, detected: true };
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    const file = Path.join(root, entry.name, "usage.json");
    try {
      const info = await FS.lstat(file);
      files.push({ path: file, size: info.size, mtimeMs: info.mtimeMs });
    } catch {
      // A session that never finished a turn has no usage file.
    }
  }
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);
  if (files.length > MAX_FILES) partial = true;
  const seen = new Map<string, ExternalUsageRecord>();
  let bytes = 0;
  for (const file of files.slice(0, MAX_FILES)) {
    if (!shouldContinue()) {
      partial = true;
      break;
    }
    if (file.size > MAX_FILE_BYTES || bytes + file.size > MAX_TOTAL_BYTES) {
      partial = true;
      continue;
    }
    const text = await safeReadUsageFile(file.path, canonicalRoot);
    if (text === null) {
      partial = true;
      continue;
    }
    bytes += file.size;
    for (const record of parseGrokUsageDocument(text)) {
      if (!record) {
        partial = true;
        continue;
      }
      if (seen.size >= MAX_RECORDS) {
        partial = true;
        break;
      }
      seen.set(record.id, record);
    }
  }
  return { records: [...seen.values()], partial, detected: true };
}
