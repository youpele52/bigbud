import * as Effect from "effect/Effect";
import type { MaintenanceObservation } from "@bigbud/contracts/server/maintenance.transport.ts";
import type { Owner } from "./owner.ts";
import type { Installation } from "./inventory.ts";
import { notice } from "./operations.ts";

// A durable receipt for one desktop producer event. Treat disk-backed facts as
// untrusted: the producer supplies no display text, commands or repair authority.
export async function receiveObservation(
  owner: Owner,
  app: Installation,
  item: MaintenanceObservation,
) {
  if (
    !/^[a-zA-Z0-9:-]{1,160}$/.test(item.id) ||
    !/^\d+\.\d+\.\d+([-+][a-zA-Z0-9.-]+)?$/.test(item.version) ||
    !Number.isSafeInteger(item.timestamp) ||
    !["start", "staged", "failed", "offline"].includes(item.phase)
  )
    return false;
  const { sql, events } = owner;
  const { id, phase, version } = item;
  const failed = phase === "failed";
  const repair = id.startsWith("repair:");
  const title = failed
    ? "bigbud couldn’t download the update"
    : phase === "offline"
      ? "Download postponed"
      : phase === "start"
        ? "Downloading bigbud"
        : "bigbud update downloaded";
  const type = failed && !repair ? "error" : failed || phase === "offline" ? "warning" : "info";
  const code =
    item.code &&
    /^(EACCES|ENOSPC|EPERM|ETIMEDOUT|ECONNRESET|ENOTFOUND|EAI_AGAIN|ERR_[A-Z_]{1,60})$/.test(
      item.code,
    )
      ? item.code
      : null;
  const commitNotice = await events.prepare(
    {
      ...notice(
        app,
        id,
        type,
        title,
        phase === "staged"
          ? "Ready for a safe quit."
          : phase === "offline"
            ? "Waiting for a connection."
            : `Version ${version}`,
      ),
      timestamp: item.timestamp,
    },
    {
      installationId: "desktop",
      version,
      phase,
      code,
      owner: app.evidence,
      installer: app.program.installer,
      installed: app.program.installed,
      platform: process.platform,
      arch: process.arch,
    },
  );
  await Effect.runPromise(
    sql.withTransaction(
      Effect.gen(function* () {
        const fresh =
          yield* sql`INSERT OR IGNORE INTO maintenance_receipts(id,phase,version,updated) VALUES(${`desktop:${id}`},${phase},${version},${Date.now()}) RETURNING id`;
        if (!fresh.length) return;
        yield* commitNotice;
      }),
    ),
  );
  return true;
}
