import { createCodexCheckpointCollector } from "./externalUsage.codexCheckpoints.ts";
import { localFileCoverageDetail } from "./externalUsage.coverage.ts";
import * as FS from "node:fs/promises";
import type { Dirent } from "node:fs";

import * as Path from "node:path";
import { safeReadUsageFile } from "./externalUsage.sources.read.ts";
import { uncombinedCountersFromRow } from "./externalUsage.counters.ts";
import { orderClaudeEntries } from "./externalUsage.sources.order.ts";
import { copilotCheckpointDelta, parseCopilotShutdownLine } from "./externalUsage.copilot.ts";
import { parseCursorUsageLine } from "./externalUsage.cursor.ts";
import { grokSessionsRoot, scanGrokUsage } from "./externalUsage.grok.ts";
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
  uncombinedCounters?: DesktopExternalUsageProviderSummary["uncombinedCounters"],
): DesktopExternalUsageProviderSummary {
  const latestCounters =
    uncombinedCounters ??
    records.toReversed().find((record) => record.uncombinedCounters?.length)?.uncombinedCounters;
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
    ...(latestCounters ? { uncombinedCounters: latestCounters } : {}),
  };
}

async function scanJsonlRoot(
  provider: "claude" | "codex" | "copilot" | "cursor" | "muse" | "ohMyPi" | "pi",
  root: string,
  reader: Reader,
  shouldContinue: () => boolean,
  requiredDirectory?: string,
  requiredFileName?: string,
): Promise<{
  records: ExternalUsageRecord[];
  partial: boolean;
  detected: boolean;
  uncombinedCounters: DesktopExternalUsageProviderSummary["uncombinedCounters"];
}> {
  let rootInfo;
  try {
    rootInfo = await FS.lstat(root);
  } catch {
    return { records: [], partial: false, detected: false, uncombinedCounters: undefined };
  }
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) {
    return { records: [], partial: true, detected: true, uncombinedCounters: undefined };
  }
  let canonicalRoot: string;
  try {
    canonicalRoot = await FS.realpath(root);
  } catch {
    return { records: [], partial: true, detected: true, uncombinedCounters: undefined };
  }
  if (canonicalRoot !== root)
    return { records: [], partial: true, detected: true, uncombinedCounters: undefined };
  const queue = [root];
  const seen = new Map<string, ExternalUsageRecord>();
  const codexTotals = provider === "codex" ? createCodexCheckpointCollector() : undefined;
  let files = 0;
  let directories = 0;
  let bytes = 0;
  let malformed = 0;
  let partial = false;
  const ambiguous = new Set<string>();
  let uncombinedCounters: DesktopExternalUsageProviderSummary["uncombinedCounters"];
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
      const text = await safeReadUsageFile(full, canonicalRoot);
      if (text === null) {
        partial = true;
        continue;
      }
      bytes += info.size;
      codexTotals?.beginFile();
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
          codexTotals?.observe(row, model);
        }
        const parsedRecords = reader(line, { model, sessionPath });
        const records = Array.isArray(parsedRecords)
          ? parsedRecords
          : parsedRecords
            ? [parsedRecords]
            : [];
        const recordCounters = records.find(
          (record) => record.uncombinedCounters?.length,
        )?.uncombinedCounters;
        if (recordCounters?.length) uncombinedCounters = recordCounters;
        else if (records.length === 0) {
          const observedCounters = uncombinedCountersFromRow(provider, parsed);
          if (observedCounters.length > 0) uncombinedCounters = observedCounters;
        }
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
            const delta = copilotCheckpointDelta(record, previousSnapshot);
            if (!delta) {
              partial = true;
              continue;
            }
            record = delta;
            copilotSnapshots.set(snapshotKey, sourceRecord);
          }
          const previous = seen.get(record.id);
          if (!previous) {
            seen.set(record.id, record);
          } else if (provider === "claude") {
            const mergedInput = Math.max(previous.inputTokens, record.inputTokens);
            const mergedOutput = Math.max(previous.outputTokens, record.outputTokens);
            const mergedCacheRead = Math.max(previous.cacheReadTokens, record.cacheReadTokens);
            const mergedCacheWrite = Math.max(previous.cacheWriteTokens, record.cacheWriteTokens);
            const mergedTotal =
              previous.reportedTokens === undefined && record.reportedTokens === undefined
                ? undefined
                : Math.max(previous.reportedTokens ?? 0, record.reportedTokens ?? 0);
            const componentTotal = mergedInput + mergedOutput + mergedCacheRead + mergedCacheWrite;
            const componentsConflict = mergedTotal !== undefined && componentTotal > mergedTotal;
            const mergedTimestamp =
              Date.parse(record.timestamp ?? "") >= Date.parse(previous.timestamp ?? "")
                ? record.timestamp
                : previous.timestamp;
            seen.set(record.id, {
              ...record,
              timestamp: mergedTimestamp ?? null,
              inputTokens: componentsConflict ? 0 : mergedInput,
              outputTokens: componentsConflict ? 0 : mergedOutput,
              cacheReadTokens: componentsConflict ? 0 : mergedCacheRead,
              cacheWriteTokens: componentsConflict ? 0 : mergedCacheWrite,
              ...(mergedTotal !== undefined
                ? {
                    reportedTokens: mergedTotal,
                    unclassifiedTokens: componentsConflict
                      ? mergedTotal
                      : mergedTotal - componentTotal,
                  }
                : {}),
            });
          } else if (JSON.stringify(previous) !== JSON.stringify(record)) {
            partial = true;
            seen.delete(record.id);
            ambiguous.add(record.id);
          }
        }
      }
      codexTotals?.endFile();
      if (seen.size >= MAX_RECORDS) break;
    }
  }
  for (const record of codexTotals?.records() ?? []) {
    if (seen.size >= MAX_RECORDS || !shouldContinue()) {
      partial = true;
      break;
    }
    if (!seen.has(record.id)) seen.set(record.id, record);
  }
  return {
    records: [...seen.values()],
    partial: partial || malformed > 0 || Boolean(codexTotals?.partial),
    detected: true,
    uncombinedCounters,
  };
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
      "ohMyPi",
      Path.join(home, ".omp", "agent", "sessions"),
      (line) => parseProviderUsageJsonl(line, 1, "ohMyPi").records[0] ?? null,
      shouldContinue,
    ),
    // One provider, two hosts: legacy Cursor CLI transcripts and Grok Build session files.
    Promise.all([
      scanJsonlRoot(
        "cursor",
        Path.join(home, ".cursor", "projects"),
        (line, context) => parseCursorUsageLine(line, context.sessionPath),
        shouldContinue,
        "agent-transcripts",
      ),
      scanGrokUsage(grokSessionsRoot(home), shouldContinue),
    ]).then(([cursor, grok]) => ({
      ...cursor,
      records: [...cursor.records, ...grok.records],
      partial: cursor.partial || grok.partial,
      detected: cursor.detected || grok.detected,
    })),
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
    const provider = (["claude", "codex", "muse", "pi", "ohMyPi", "cursor", "copilot"] as const)[
      index
    ]!;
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
      localFileCoverageDetail(provider, source.detected, source.partial, source.records.length),
      source.uncombinedCounters,
    );
  });
  return {
    records: sources.flatMap((source) => source.records),
    providers,
    partial: sources.some((source) => source.partial),
  };
}
