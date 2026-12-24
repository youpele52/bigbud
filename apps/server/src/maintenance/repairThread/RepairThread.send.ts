import {
  CommandId,
  LOCAL_EXECUTION_TARGET_ID,
  MessageId,
  ProjectId,
  ThreadId,
} from "@bigbud/contracts/core/baseSchemas";
import { BUILT_IN_CHATS_PROJECT_ID } from "@bigbud/contracts/constants/project.constant.ts";
import { newThreadProviderModes } from "@bigbud/shared/providerModes";
import * as Effect from "effect/Effect";
import type { DeliveryHandler, DeliveryOutcome } from "../../delivery/dispatcher.ts";
import { ensureOrchestrationProjectState } from "../../orchestration/Services/OrchestrationEngine.ts";
import type { Owner } from "../owner.ts";
import { updatableTools } from "../tools.ts";
import { currentModel, prepareDraft, type RepairOutputs } from "./RepairThread.draft.ts";
import { repairStore, type RepairIncident } from "./RepairThread.store.ts";

const run = Effect.runPromise;
export const repairThreadJobKind = "repair-thread";
const GIVE_UP_MS = 60 * 60 * 1000;

/** Only a ready, local, last-used model may start by itself, and never on the broken tool. */
async function automaticModel(owner: Owner, incident: RepairIncident) {
  if (owner.writesStopped?.()) return null;
  if ((await run(owner.policy.read)).policy.failureAction !== "auto") return null;
  const { selection, lastUsed } = await currentModel(owner);
  if (!selection || !lastUsed) return null;
  const broken = updatableTools.get(incident.installationId)?.providers ?? [];
  return broken.includes(selection.provider) ? null : selection;
}

/**
 * Decides each new incident once. The unique failure key means a failure bigbud already sent a
 * prompt for is left to the user, also after a crash.
 */
export async function decideNewIncidents(owner: Owner) {
  const { sql } = owner;
  const store = repairStore(sql);
  for (const incident of await run(store.undecided)) {
    if (!incident.failureKey || !(await automaticModel(owner, incident))) {
      await run(store.keepDraft(incident.id));
      continue;
    }
    await run(
      sql.withTransaction(
        Effect.gen(function* () {
          const claimed = yield* sql`UPDATE OR IGNORE maintenance_incidents
            SET repair_mode='auto',state='repairing',sent_at=${Date.now()},thread_id=${incident.threadId}
            WHERE id=${incident.id} AND repair_mode IS NULL AND state IN ('new','presented') RETURNING id`;
          if (claimed.length === 0) {
            yield* store.keepDraft(incident.id);
            return;
          }
          yield* owner.events.store.enqueue(
            `${repairThreadJobKind}:${incident.id}`,
            repairThreadJobKind,
            JSON.stringify({ id: incident.id }),
            Date.now(),
          );
        }),
      ),
    );
  }
}

/** Hands an unsent automatic repair back to the user. Its failure key stays used. */
const returnToUser = (owner: Owner, id: string) =>
  run(
    owner.sql`UPDATE maintenance_incidents SET state='new',sent_at=NULL
      WHERE id=${id} AND state='repairing' AND child IS NULL`,
  );

/** A crash after sending must link the thread, not send again with a newer prompt or mode. */
const alreadySent = async (owner: Owner, commandId: string) =>
  (
    await run(
      owner.sql`SELECT 1 FROM orchestration_command_receipts
        WHERE command_id=${commandId} AND status='accepted'`,
    )
  ).length > 0;

const threadExists = async (owner: Owner, threadId: string) =>
  (await run(owner.sql`SELECT 1 FROM projection_threads WHERE thread_id=${threadId}`)).length > 0;

/** Sends one prepared prompt. Every command ID is derived from the incident, so a retry is safe. */
export function repairThreadHandler(owner: Owner, outputs: RepairOutputs): DeliveryHandler {
  const { sql, orchestrationEngine: engine } = owner;
  const send: DeliveryHandler = async (job, valid) => {
    const { id } = JSON.parse(job.payload) as { id: string };
    const store = repairStore(sql);
    const incident = await run(store.load(id));
    if (incident?.state !== "repairing" || incident.childId) return "delivered";
    if (!(await valid())) return "deferred";
    const threadId = ThreadId.make(incident.threadId);
    const started = await threadExists(owner, threadId);
    const selection = started ? null : await automaticModel(owner, incident);
    if (!started && !selection) {
      await returnToUser(owner, id);
      return "delivered";
    }
    const sendId = CommandId.make(`server:maintenance:repair:${threadId}:send`);
    if (started && (await alreadySent(owner, sendId))) {
      await run(store.link(id, threadId));
      return "delivered";
    }
    if (started && owner.writesStopped?.()) return "deferred";
    if (Date.now() - (incident.sentAt ?? 0) > GIVE_UP_MS) {
      if (started) await run(store.link(id, threadId));
      else await returnToUser(owner, id);
      return "delivered";
    }
    const chosen = selection ?? (await savedSelection(owner, threadId));
    const config = {
      providers: await run(owner.registry.getProviders),
      settings: await run(owner.serverSettings.getSettings),
    };
    const modes = newThreadProviderModes(chosen.provider, config);
    const draft = await prepareDraft(owner, outputs, incident, {
      selection: chosen,
      note: null,
      lastUsed: true,
    });
    const projectId = ProjectId.make(BUILT_IN_CHATS_PROJECT_ID);
    // Dates are part of the command, so a retry must repeat the first ones exactly.
    const createdAt = new Date(incident.sentAt ?? incident.created).toISOString();
    if (!started) {
      await run(ensureOrchestrationProjectState(engine, projectId));
      await run(
        engine.dispatch({
          type: "thread.create",
          commandId: CommandId.make(`server:maintenance:repair:${incident.threadId}:create`),
          threadId,
          projectId,
          title: draft.title,
          modelSelection: chosen,
          ...modes,
          providerRuntimeExecutionTargetId: LOCAL_EXECUTION_TARGET_ID,
          workspaceExecutionTargetId: LOCAL_EXECUTION_TARGET_ID,
          executionTargetId: LOCAL_EXECUTION_TARGET_ID,
          branch: null,
          worktreePath: null,
          createdAt,
        }),
      );
    }
    await run(
      engine.dispatch({
        type: "thread.turn.start",
        commandId: sendId,
        threadId,
        message: {
          messageId: MessageId.make(`maintenance-repair:${incident.threadId}`),
          role: "user",
          text: draft.prompt,
          attachments: [],
        },
        modelSelection: chosen,
        ...modes,
        createdAt,
      }),
    );
    await run(store.link(id, threadId));
    return "delivered";
  };
  return (job, valid) => send(job, valid).catch((): DeliveryOutcome => "deferred");
}

/** After a crash between the two commands, the thread already says which model it runs on. */
async function savedSelection(owner: Owner, threadId: string) {
  const [row] = await run(
    owner.sql<{ selection: string }>`SELECT model_selection_json AS selection
      FROM projection_threads WHERE thread_id=${threadId}`,
  );
  if (!row) throw new Error("Repair thread is unavailable");
  return JSON.parse(row.selection) as NonNullable<Awaited<ReturnType<typeof automaticModel>>>;
}
