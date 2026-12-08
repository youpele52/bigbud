import * as FS from "node:fs/promises";
import type { Dirent } from "node:fs";

import * as Path from "node:path";
import { orderClaudeEntries } from "./externalUsage.sources.order.ts";
import { copilotCheckpointDelta, parseCopilotShutdownLine } from "./externalUsage.copilot.ts";
import { parseCursorUsageLine } from "./externalUsage.cursor.ts";
import type {
  DesktopExternalUsageProvider,
  DesktopExternalUsageProviderSummary,
} from "@bigbud/contracts/server/externalUsage.ts";
import {
  parseClaudeUsageRecordsLine,
  parseCodexUsageLine,
  parseMuseUsageLine,
  parseProviderUsageJsonl,
  type ExternalUsageRecord,
} from "./externalUsage.parse.ts";

const MAX_FILES = 400;
const MAX_DIRECTORIES = 400;
const MAX_FILE_BYTES = 1_000_000;
const MAX_TOTAL_BYTES = 32_000_000;
const MAX_RECORDS = 50_000;
type Reader = (
  line: string,
  context: { model: string | null; sessionPath: string },
) => ExternalUsageRecord | ReadonlyArray<ExternalUsageRecord> | null;

export interface ExternalUsageSourceScan {
  readonly records: ReadonlyArray<ExternalUsageRecord>;
  readonly providers: ReadonlyArray<DesktopExternalUsageProviderSummary>;
  readonly partial: boolean;
}

function baseSummary(
  provider: DesktopExternalUsageProvider,
  status: DesktopExternalUsageProviderSummary["status"],
  records: ReadonlyArray<ExternalUsageRecord>,
  detail: string,
): DesktopExternalUsageProviderSummary {
  return {
    provider,
    status,
    responseCount: records.filter((record) => record.granularity !== "aggregate").length || null,
    ...(records.some((record) => record.granularity === "aggregate")
      ? { granularity: "aggregate" as const }
      : records.length > 0
        ? { granularity: "response" as const }
        : {}),
    detail,
  };
}

async function safeRead(filePath: string, root: string): Promise<string | null> {
  try {
    const before = await FS.lstat(filePath);
    if (!before.isFile() || before.isSymbolicLink() || before.size > MAX_FILE_BYTES) return null;
    const real = await FS.realpath(filePath);
    if (!real.startsWith(`${root}${Path.sep}`)) return null;
    const handle = await FS.open(real, "r");
    try {
      const opened = await handle.stat();
      if (
        !opened.isFile() ||
        opened.dev !== before.dev ||
        opened.ino !== before.ino ||
        opened.size !== before.size
      )
        return null;
      const data = Buffer.alloc(opened.size + 1);
      let read = 0;
      while (read < data.length) {
        const result = await handle.read(data, read, data.length - read, read);
        if (result.bytesRead === 0) break;
        read += result.bytesRead;
      }
      const after = await handle.stat();
      if (read !== opened.size || after.size !== opened.size || after.mtimeMs !== opened.mtimeMs)
        return null;
      return data.subarray(0, read).toString("utf8");
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

async function scanJsonlRoot(
  provider: "claude" | "codex" | "copilot" | "cursor" | "muse" | "pi",
  root: string,
  reader: Reader,
  shouldContinue: () => boolean,
  requiredDirectory?: string,
  requiredFileName?: string,
): Promise<{ records: ExternalUsageRecord[]; partial: boolean; detected: boolean }> {
  let rootInfo;
  try {
    rootInfo = await FS.lstat(root);
  } catch {
    return { records: [], partial: false, detected: false };
  }
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) {
    return { records: [], partial: true, detected: true };
  }
  let canonicalRoot: string;
  try {
    canonicalRoot = await FS.realpath(root);
  } catch {
    return { records: [], partial: true, detected: true };
  }
  if (canonicalRoot !== root) return { records: [], partial: true, detected: true };
  const queue = [root];
  const seen = new Map<string, ExternalUsageRecord>();
  let files = 0;
  let directories = 0;
  let bytes = 0;
  let malformed = 0;
  let partial = false;
  const ambiguous = new Set<string>();
  while (queue.length && shouldContinue()) {
    if (++directories > MAX_DIRECTORIES) {
      partial = true;
      break;
    }
    const directory = queue.shift()!;
    let entries: Dirent<string>[];
    try {
      entries = await FS.readdir(directory, { withFileTypes: true, encoding: "utf8" });
    } catch {
      partial = true;
      continue;
    }
    let orderedEntries = entries;
    if (provider === "claude") {
      const ordered = await orderClaudeEntries(entries, directory);
      orderedEntries = ordered.entries;
      partial ||= ordered.partial;
    }
    for (const entry of orderedEntries) {
      if (!shouldContinue()) break;
      const full = Path.join(directory, entry.name);
      if (entry.isSymbolicLink()) {
        partial = true;
        continue;
      }
      if (entry.isDirectory()) {
        if (queue.length + files < MAX_FILES) queue.push(full);
        else partial = true;
        continue;
      }
      if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
      if (requiredDirectory && !full.split(Path.sep).includes(requiredDirectory)) continue;
      if (requiredFileName && entry.name !== requiredFileName) continue;
      if (++files > MAX_FILES) {
        partial = true;
        break;
      }
      let info;
      try {
        info = await FS.lstat(full);
      } catch {
        partial = true;
        continue;
      }
      if (info.size > MAX_FILE_BYTES || bytes + info.size > MAX_TOTAL_BYTES) {
        partial = true;
        continue;
      }
      const text = await safeRead(full, canonicalRoot);
      if (text === null) {
        partial = true;
        continue;
      }
      bytes += info.size;
      let model: string | null = null;
      const sessionPath =
        provider === "copilot" ? Path.basename(Path.dirname(full)) : Path.relative(root, full);
      const copilotSnapshots = new Map<string, ExternalUsageRecord>();
      const copilotSnapshotEvents = new Map<string, ExternalUsageRecord>();
      for (const line of text.split("\n")) {
        if (!shouldContinue()) break;
        if (!line) continue;
        if (seen.size >= MAX_RECORDS) {
          partial = true;
          break;
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(line);
        } catch {
          malformed++;
          continue;
        }
        if (provider === "codex" && typeof parsed === "object" && parsed !== null) {
          const row = parsed as Record<string, unknown>;
          const payload =
            typeof row.payload === "object" && row.payload !== null
              ? (row.payload as Record<string, unknown>)
              : null;
          if (row.type === "turn_context" && typeof payload?.model === "string")
            model = payload.model;
          // Cumulative-only token_count events are deliberately not mixed with request ledger records.
          if (row.type === "event_msg" && payload?.type === "token_count") partial = true;
        }
        const parsedRecords = reader(line, { model, sessionPath });
        const records = Array.isArray(parsedRecords)
          ? parsedRecords
          : parsedRecords
            ? [parsedRecords]
            : [];
        if (records.length === 0 && typeof parsed === "object" && parsed !== null) {
          const row = parsed as Record<string, unknown>;
          const message =
            typeof row.message === "object" && row.message !== null
              ? (row.message as Record<string, unknown>)
              : null;
          if (
            (provider === "copilot" && row.type === "session.shutdown") ||
            (provider === "cursor" &&
              row.role === "assistant" &&
              typeof message?.usage === "object" &&
              message.usage !== null)
          )
            partial = true;
        }
        for (const sourceRecord of records) {
          let record = sourceRecord;
          if (ambiguous.has(record.id)) continue;
          if (provider === "copilot") {
            const previousEvent = copilotSnapshotEvents.get(record.id);
            if (previousEvent) {
              if (JSON.stringify(previousEvent) !== JSON.stringify(record)) {
                partial = true;
                ambiguous.add(record.id);
                seen.delete(record.id);
              }
              continue;
            }
            copilotSnapshotEvents.set(record.id, record);
            const snapshotKey = record.model ?? "unknown";
            const previousSnapshot = copilotSnapshots.get(snapshotKey);
            copilotSnapshots.set(snapshotKey, record);
            record = copilotCheckpointDelta(record, previousSnapshot);
          }
          const previous = seen.get(record.id);
          if (!previous) {
            seen.set(record.id, record);
          } else if (provider === "claude") {
            seen.set(record.id, {
              ...record,
              timestamp:
                Date.parse(record.timestamp) >= Date.parse(previous.timestamp)
                  ? record.timestamp
                  : previous.timestamp,
              inputTokens: Math.max(previous.inputTokens, record.inputTokens),
              outputTokens: Math.max(previous.outputTokens, record.outputTokens),
              cacheReadTokens: Math.max(previous.cacheReadTokens, record.cacheReadTokens),
              cacheWriteTokens: Math.max(previous.cacheWriteTokens, record.cacheWriteTokens),
            });
          } else if (JSON.stringify(previous) !== JSON.stringify(record)) {
            partial = true;
            seen.delete(record.id);
            ambiguous.add(record.id);
          }
        }
      }
      if (seen.size >= MAX_RECORDS) break;
    }
  }
  return { records: [...seen.values()], partial: partial || malformed > 0, detected: true };
}

export async function readExternalUsageSources(
  home: string,
  shouldContinue: () => boolean,
): Promise<ExternalUsageSourceScan> {
  const sources = await Promise.all([
    scanJsonlRoot(
      "claude",
      Path.join(home, ".claude", "projects"),
      (line) => parseClaudeUsageRecordsLine(line),
      shouldContinue,
    ),
    scanJsonlRoot(
      "codex",
      Path.join(home, ".codex", "sessions"),
      (line, context) => parseCodexUsageLine(line, context.model),
      shouldContinue,
    ),
    scanJsonlRoot(
      "muse",
      Path.join(home, ".muse", "sessions"),
      (line) => parseMuseUsageLine(line),
      shouldContinue,
    ),
    scanJsonlRoot(
      "pi",
      Path.join(home, ".pi", "agent", "sessions"),
      (line) => parseProviderUsageJsonl(line, 1).records[0] ?? null,
      shouldContinue,
    ),
    scanJsonlRoot(
      "cursor",
      Path.join(home, ".cursor", "projects"),
      (line, context) => parseCursorUsageLine(line, context.sessionPath),
      shouldContinue,
      "agent-transcripts",
    ),
    scanJsonlRoot(
      "copilot",
      Path.join(
        process.env.COPILOT_HOME
          ? Path.resolve(process.env.COPILOT_HOME)
          : Path.join(home, ".copilot"),
        "session-state",
      ),
      (line, context) => parseCopilotShutdownLine(line, context.sessionPath),
      shouldContinue,
      undefined,
      "events.jsonl",
    ),
  ]);
  const providers: DesktopExternalUsageProviderSummary[] = sources.map((source, index) => {
    const provider = (["claude", "codex", "muse", "pi", "cursor", "copilot"] as const)[index]!;
    return baseSummary(
      provider,
      !source.detected
        ? "not-detected"
        : source.partial
          ? "partial"
          : source.records.length
            ? "available"
            : "no-data",
      source.records,
      !source.detected
        ? "Local source not detected."
        : source.partial
          ? provider === "codex"
            ? "Stable response-ledger records only; cumulative token_count snapshots are excluded."
            : provider === "cursor"
              ? "Some local transcript counters were skipped; account and team sources are excluded."
              : "Some local usage records were skipped or could not be normalized."
          : source.records.length || provider === "muse"
            ? provider === "copilot"
              ? "Persisted session-shutdown totals only; active or unclosed sessions are not covered."
              : provider === "cursor"
                ? "Local agent-transcript token counters only; account and team reporting are excluded."
                : provider === "muse"
                  ? "Default ~/.muse/sessions source only; custom homes are not covered."
                  : "Read from local provider session usage records."
            : "Local source detected; no usage records were available.",
    );
  });
  return {
    records: sources.flatMap((source) => source.records),
    providers,
    partial: sources.some((source) => source.partial),
  };
}
