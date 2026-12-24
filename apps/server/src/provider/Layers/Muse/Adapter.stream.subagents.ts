/**
 * Maps Muse `subagent` items (SDK 1.4.14 `ItemKind "subagent"`) to the shared
 * `providerSubagentEvent`, and keeps a bounded index used by per-subagent Stop
 * (`subagent/stop` needs the durable `subagentId`) and by child approval labels.
 *
 * The item's stable `itemId` is the native task identity. `status` is an open enum where
 * anything other than `inProgress` is terminal; an unknown terminal value is never treated as
 * success. Only fields Muse reports are set.
 *
 * @module MuseAdapter.stream.subagents
 */
import type { ProviderRuntimeEvent, TaskUpdatedPayload, TurnId } from "@bigbud/contracts";
import { Option } from "effect";

import { providerSubagentEvent, providerSubagentTaskId } from "../../providerSubagents.ts";
import { museEventBase } from "./Adapter.stream.base.ts";
import type { MuseSessionState, MuseSubagentRecord } from "./Adapter.types.ts";
import type { MuseNotification } from "./Client.ts";
import {
  decodeSubagentItem,
  type MuseApprovalRequestParams,
  type MuseSubagentItem,
} from "./Client.schema.ts";

/** Indexed subagents per session; the oldest settled entry is evicted first. */
export const MUSE_SUBAGENTS_MAX = 128;

const ITEM_METHODS = new Set(["item/started", "item/updated", "item/completed"]);

/** True for an item lifecycle notification about a `subagent` item. */
export function isMuseSubagentItemNotification(notification: MuseNotification): boolean {
  if (!ITEM_METHODS.has(notification.method)) return false;
  const item = notification.params?.item;
  return typeof item === "object" && item !== null && "kind" in item && item.kind === "subagent";
}

function museSubagentStatus(item: MuseSubagentItem): {
  readonly status: TaskUpdatedPayload["status"];
  readonly terminalReason?: string | undefined;
} {
  const reason = item.failureReason ?? item.result?.errorKind;
  switch (item.status) {
    case "inProgress":
      return { status: "inProgress" };
    case "completed":
      return { status: "completed" };
    case "cancelled":
      return { status: "stopped", terminalReason: reason };
    case "failed":
    case "rejected":
    case "timedOut":
      return { status: "failed", terminalReason: reason ?? item.status };
    default:
      // Terminal-unknown (SDK: unknown values are terminal): never shown as success.
      return { status: "failed", terminalReason: reason ?? item.status };
  }
}

/** The name a subagent is shown under in the parent thread. */
function museSubagentLabel(item: MuseSubagentItem) {
  return item.fallbackText?.trim() || item.role?.trim() || "Subagent";
}

function remember(state: MuseSessionState, itemId: string, record: MuseSubagentRecord) {
  const index = (state.subagents ??= new Map());
  index.delete(itemId);
  index.set(itemId, record);
  if (index.size <= MUSE_SUBAGENTS_MAX) return;
  const settled = [...index].find(([, entry]) => !entry.running)?.[0];
  index.delete(settled ?? index.keys().next().value!);
}

/**
 * The `task.updated` event for a subagent item notification, or none when the item is
 * malformed or older than the revision already applied (replace-iff-higher).
 */
export function mapMuseSubagentItem(
  state: MuseSessionState,
  notification: MuseNotification,
): ReadonlyArray<ProviderRuntimeEvent> {
  const decoded = decodeSubagentItem(notification.params?.item);
  if (Option.isNone(decoded)) return [];
  const item = decoded.value;
  const previous = state.subagents?.get(item.itemId);
  if (previous && item.revision < previous.revision) return [];
  const { status, terminalReason } = museSubagentStatus(item);
  const running = status === "inProgress";
  const label = museSubagentLabel(item);
  remember(state, item.itemId, {
    subagentId: item.subagentId ?? previous?.subagentId,
    label,
    running,
    revision: item.revision,
  });
  const turnId = item.turnId ? (item.turnId as TurnId) : undefined;
  const base = { ...museEventBase(state.threadId, turnId), sessionEpoch: state.sessionEpoch };
  const usage = item.usage;
  return [
    providerSubagentEvent(base, {
      taskId: providerSubagentTaskId("muse", state.threadId, state.sessionEpoch, item.itemId),
      nativeId: item.itemId,
      status,
      subject: label,
      subagentType: item.role,
      prompt: item.objective,
      depth: item.depth,
      ...(usage || item.durationMs !== undefined
        ? {
            metrics: {
              totalTokens: usage ? usage.inputTokens + usage.outputTokens : undefined,
              durationMs: item.durationMs,
            },
          }
        : {}),
      ...(running ? {} : { resultSummary: item.result?.summary, endedAt: base.createdAt }),
      terminalReason,
      source: "lifecycle",
      freshness: {
        sessionEpoch: String(state.sessionEpoch),
        sourcePriority: 4,
        providerRevision: item.revision,
        observedOrdinal: item.revision,
      },
      createdAt: base.createdAt,
      turnId,
    }),
  ];
}

/**
 * Restores the index from the items a resume served, so Stop and approval labels still know
 * subagents started before the resume. Index only: no rows are emitted.
 */
export function seedMuseSubagents(state: MuseSessionState, items: ReadonlyArray<unknown>) {
  for (const item of items) {
    const notification = { method: "item/updated", params: { item } };
    if (isMuseSubagentItemNotification(notification)) mapMuseSubagentItem(state, notification);
  }
}

/** The live subagent Stop targets, or undefined when it is not running in this session. */
export function runningMuseSubagentId(state: MuseSessionState, itemId: string) {
  const record = state.subagents?.get(itemId);
  return record?.running ? record.subagentId : undefined;
}

/**
 * Where a child approval (`subagentOrigin`) is shown: the parent's current turn, labelled with
 * the subagent's name. Parent-own approvals return undefined and keep today's mapping.
 */
export function museApprovalSubagentOrigin(
  state: MuseSessionState,
  params: MuseApprovalRequestParams,
): { readonly label: string; readonly turnId: TurnId | undefined } | undefined {
  const origin = params.subagentOrigin;
  if (!origin) return undefined;
  let label = "Subagent";
  for (const record of state.subagents?.values() ?? [])
    if (record.subagentId === origin.subagentId) label = record.label;
  return { label, turnId: state.activeTurnId };
}
