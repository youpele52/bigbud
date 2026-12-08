import { createHash } from "node:crypto";
import { makeExternalUsageRecord, type ExternalUsageRecord } from "./externalUsage.record.ts";

const MAX_FILES = 400;
const MAX_SESSIONS = 50_000;
const MAX_SESSION_ID_LENGTH = 256;

interface SessionState {
  readonly sessionId: string;
  files: number;
  eligible: boolean;
  ledgerSeen: boolean;
  reportedTokens: number | null;
  model: string | null;
  modelAmbiguous: boolean;
}

export interface CodexCheckpointCollector {
  readonly partial: boolean;
  beginFile(): void;
  observe(value: unknown, model?: string | null): void;
  endFile(): void;
  records(): ReadonlyArray<ExternalUsageRecord>;
}

function object(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function validSessionId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= MAX_SESSION_ID_LENGTH &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
  );
}

function validTokenCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function hasParentOrForkMarker(meta: Record<string, unknown>): boolean {
  return (
    [
      "parent_session_id",
      "parentSessionId",
      "parent_thread_id",
      "parentThreadId",
      "parent_id",
      "parentId",
      "forked_from_session_id",
      "forkedFromSessionId",
      "forked_from_id",
      "forkedFromId",
      "originating_session_id",
      "originatingSessionId",
    ].some((key) => {
      const value = meta[key];
      return value !== undefined && value !== null && value !== "";
    }) ||
    (() => {
      const subagent = object(meta.source)?.subagent;
      return subagent !== undefined && subagent !== null && subagent !== false;
    })()
  );
}

function safeModel(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 && !value.trim().startsWith("<")
    ? value.trim().slice(0, 256)
    : null;
}

/** Collects Codex cumulative-only snapshots without using file paths as session identity. */
export function createCodexCheckpointCollector(): CodexCheckpointCollector {
  const sessions = new Map<string, SessionState>();
  let files = 0;
  let currentSession: SessionState | null = null;
  let fileAmbiguous = false;
  let isPartial = false;

  const invalidate = (state: SessionState | null) => {
    if (state) state.eligible = false;
    isPartial = true;
  };

  return {
    get partial() {
      return isPartial;
    },
    beginFile() {
      if (currentSession) {
        invalidate(currentSession);
        fileAmbiguous = true;
      }
      files += 1;
      currentSession = null;
      fileAmbiguous = files > MAX_FILES;
      if (fileAmbiguous) isPartial = true;
    },
    observe(value, suppliedModel = null) {
      const row = object(value);
      if (!row) return;
      const payload = object(row.payload);
      if (row.type === "session_meta") {
        if (fileAmbiguous) return;
        const sessionId = payload?.id;
        if (!validSessionId(sessionId) || !payload) {
          invalidate(currentSession);
          currentSession = null;
          fileAmbiguous = true;
          return;
        }
        if (currentSession) {
          invalidate(currentSession);
          fileAmbiguous = true;
        }
        let state = sessions.get(sessionId);
        if (!state) {
          if (sessions.size >= MAX_SESSIONS) {
            isPartial = true;
            fileAmbiguous = true;
            currentSession = null;
            return;
          }
          state = {
            sessionId,
            files: 0,
            eligible: true,
            ledgerSeen: false,
            reportedTokens: null,
            model: null,
            modelAmbiguous: false,
          };
          sessions.set(sessionId, state);
        }
        state.files += 1;
        if (state.files !== 1) invalidate(state);
        if (hasParentOrForkMarker(payload)) invalidate(state);
        currentSession = state;
        return;
      }
      if (row.type === "turn_context") {
        const model = safeModel(payload?.model ?? suppliedModel);
        if (!model || !currentSession || fileAmbiguous) return;
        if (currentSession.model && currentSession.model !== model) {
          currentSession.model = null;
          currentSession.modelAmbiguous = true;
        } else if (!currentSession.modelAmbiguous) {
          currentSession.model = model;
        }
        return;
      }
      if (row.type === "token_usage_record") {
        if (!currentSession || fileAmbiguous) return;
        currentSession.ledgerSeen = true;
        currentSession.eligible = false;
        return;
      }
      if (row.type !== "event_msg" || payload?.type !== "token_count") return;
      const info = object(payload.info);
      const totalUsage = object(info?.total_token_usage);
      const total = totalUsage?.total_tokens;
      if (!validTokenCount(total)) return;
      if (!currentSession || fileAmbiguous) {
        isPartial = true;
        return;
      }
      if (currentSession.reportedTokens === null || total > currentSession.reportedTokens)
        currentSession.reportedTokens = total;
    },
    endFile() {
      if (fileAmbiguous) invalidate(currentSession);
      currentSession = null;
      fileAmbiguous = false;
    },
    records() {
      const records: ExternalUsageRecord[] = [];
      for (const state of sessions.values()) {
        if (!state.eligible || state.ledgerSeen || state.reportedTokens === null) continue;
        const id = createHash("sha256").update(state.sessionId).digest("hex").slice(0, 32);
        const record = makeExternalUsageRecord(
          `codex-checkpoint:${id}`,
          null,
          state.modelAmbiguous ? null : state.model,
          "codex",
          0,
          0,
          0,
          0,
          "aggregate",
          undefined,
          { reportedTokens: state.reportedTokens, componentsComplete: false },
        );
        if (record) records.push(record);
      }
      return records;
    },
  };
}
