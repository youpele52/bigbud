import type { ModelSelection, ProviderKind, ServerProvider } from "@bigbud/contracts";
import { ModelSelection as ModelSelectionSchema } from "@bigbud/contracts/orchestration/orchestration.provider.ts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { SqlClient } from "effect/sql/SqlClient";
import { maintenanceOwner } from "../events.ts";

export interface RepairModel {
  readonly selection: ModelSelection | null;
  readonly note: string | null;
  /** The user's last model can run the repair right now, on this computer. */
  readonly lastUsed: boolean;
}

export const providerReady = (providers: ReadonlyArray<ServerProvider>, kind: ProviderKind) =>
  providers.some(
    (provider) =>
      provider.provider === kind &&
      provider.enabled &&
      provider.installed &&
      provider.status === "ready" &&
      provider.auth.status !== "unauthenticated",
  );

const isLocal = (targets: string) =>
  Object.values(JSON.parse(targets) as Record<string, string | null>).every(
    (target) => target === null || target === "local",
  );

/**
 * Picks the model the user last sent a message with. If its provider is not ready, picks the most
 * recent other provider that is, and says so.
 */
export const chooseRepairModel = Effect.fn("maintenance.chooseRepairModel")(function* (
  sql: SqlClient,
  providers: ReadonlyArray<ServerProvider>,
) {
  // One row per provider, newest first; SQLite returns the other columns of the newest row.
  const rows = yield* sql<{ selection: string; targets: string }>`
    SELECT model_selection_json AS selection, execution_targets_json AS targets, max(sequence)
    FROM maintenance_human_model_selections WHERE owner=${maintenanceOwner}
    GROUP BY provider_kind ORDER BY max(sequence) DESC`;
  const used = rows.flatMap((row) => {
    const selection: unknown = JSON.parse(row.selection);
    return Schema.is(ModelSelectionSchema)(selection)
      ? [{ selection, local: isLocal(row.targets) }]
      : [];
  });
  const [last] = used;
  const ready = used.find(({ selection }) => providerReady(providers, selection.provider));
  if (!ready)
    return {
      selection: null,
      note: "No provider you have used is ready. Choose a model before you send.",
      lastUsed: false,
    } satisfies RepairModel;
  if (ready === last)
    return { selection: ready.selection, note: null, lastUsed: ready.local } satisfies RepairModel;
  return {
    selection: ready.selection,
    note: `Your last-used model isn’t ready, so this uses ${ready.selection.model}.`,
    lastUsed: false,
  } satisfies RepairModel;
});
