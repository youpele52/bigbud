import { createHash } from "node:crypto";
import type {
  MaintenanceIncident,
  MaintenanceRepairDraft,
} from "@bigbud/contracts/server/maintenance.ts";
import * as Effect from "effect/Effect";
import type { Owner } from "../owner.ts";
import { DAY_MS, operationStore } from "../update/Operation.store.ts";
import { chooseRepairModel, type RepairModel } from "./RepairThread.model.ts";
import { repairPrompt, type RepairOutput } from "./RepairThread.prompt.ts";
import { repairStore, type RepairIncident } from "./RepairThread.store.ts";

const run = Effect.runPromise;
const needsAttention = new Set<RepairIncident["state"]>(["new", "presented", "blocked"]);
const KEPT_OUTPUTS = 50;
const KEPT_MS = 30 * DAY_MS;

/** Reads an incident's redacted output once; the evidence store is a slow private bridge. */
export function repairOutputs(owner: Owner) {
  const known = new Map<string, string | null>();
  return async (incident: RepairIncident): Promise<RepairOutput> => {
    const { id, evidence, created } = incident;
    if (Date.now() - created >= KEPT_MS) return { missing: "expired" };
    if (!evidence || !owner.events.archive) return { missing: "unavailable" };
    const saved = known.get(id);
    if (saved !== undefined) return { text: saved };
    const claim = createHash("sha256").update(evidence).digest("hex");
    const record = await owner.events.archive.read(id, evidence, claim, created).catch(() => null);
    if (!record) return { missing: "unavailable" };
    const { evidence: facts } = JSON.parse(record.json) as { evidence?: { output?: unknown } };
    const output = typeof facts?.output === "string" ? facts.output : null;
    if (known.size >= KEPT_OUTPUTS) known.clear();
    known.set(id, output);
    return { text: output };
  };
}
export type RepairOutputs = ReturnType<typeof repairOutputs>;

export async function prepareDraft(
  owner: Owner,
  outputs: RepairOutputs,
  incident: RepairIncident,
  model: RepairModel,
): Promise<MaintenanceRepairDraft> {
  const operation = await run(operationStore(owner.sql).load(incident.id));
  const output = await outputs(incident);
  const { title, prompt } = repairPrompt(incident, operation, output);
  return {
    threadId: incident.threadId,
    title,
    prompt,
    modelSelection: model.selection,
    modelNote: model.note,
  };
}

export const currentModel = async (owner: Owner) =>
  run(chooseRepairModel(owner.sql, await run(owner.registry.getProviders)));

const suggestion = (incident: RepairIncident) =>
  incident.childId
    ? "Open the repair thread to see its progress."
    : "Review the prepared message and send it to have it fixed.";

/** Open incidents for the window, each with the same draft for as long as nothing was sent. */
export async function repairIncidents(
  owner: Owner,
  outputs: RepairOutputs,
): Promise<ReadonlyArray<MaintenanceIncident>> {
  const incidents = await run(repairStore(owner.sql).open);
  if (incidents.length === 0) return [];
  const model = await currentModel(owner);
  const rank = { presented: 0, new: 1 } as Partial<Record<RepairIncident["state"], number>>;
  const rows = await Promise.all(
    incidents.map(async (incident) => ({
      id: incident.id,
      installationId: incident.installationId,
      title: incident.title,
      suggestion: suggestion(incident),
      state: incident.state,
      detail: incident.detail,
      childId: incident.childId,
      draft:
        incident.childId === null && needsAttention.has(incident.state)
          ? await prepareDraft(owner, outputs, incident, model)
          : null,
    })),
  );
  return rows.toSorted((a, b) => (rank[a.state] ?? 2) - (rank[b.state] ?? 2));
}
