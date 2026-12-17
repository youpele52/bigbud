import * as Effect from "effect/Effect";
import type { Owner } from "./owner.ts";
import { retryAt } from "./checks.ts";
import type { Installation } from "./inventory.ts";

export type UpdateReceipt = { phase: string; updated: number };
export const retryAttempt = (receipt: UpdateReceipt | undefined) =>
  receipt?.phase === "retry-1" ? 2 : receipt?.phase === "retry-2" ? 3 : 1;

// Only a confirmed failed download may move back to ready. A lost IPC reply keeps the original intent.
export async function postponeDownload(
  owner: Owner,
  row: Installation,
  id: string,
  attempt: number,
) {
  const { sql, events } = owner;
  const { policy } = await Effect.runPromise(owner.policy.read);
  const now = new Date();
  const due = await retryAt(owner, policy, attempt, now);
  await Effect.runPromise(
    sql.withTransaction(
      Effect.gen(function* () {
        const changed =
          yield* sql`UPDATE maintenance_receipts SET phase=${due === null ? "offline" : `retry-${attempt}`},updated=${due ?? Date.now()} WHERE id=${id} AND phase='started' RETURNING id`;
        if (!changed.length || due !== null) return;
        yield* events.publish({
          id,
          installationId: row.program.id,
          type: "warning",
          title: "Download postponed",
          description: "The connection was interrupted. Retry from Maintenance when ready.",
          timestamp: Date.now(),
        });
      }),
    ),
  );
  return due === null ? ("delivered" as const) : ("deferred" as const);
}
