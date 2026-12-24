import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { DeliveryOutcome } from "../../delivery/dispatcher.ts";
import { maintenanceOwner } from "../events.ts";
import type { Owner } from "../owner.ts";
import { updatableTools, versionAtLeast } from "../tools.ts";
import { RestartResult, unknownVersion } from "../worker.ts";
import { fail, failure, succeed } from "./Operation.outcome.ts";
import { step, type Turn } from "./Operation.steps.ts";
import { toolUse } from "./Operation.usage.ts";

const run = Effect.runPromise;
/** After this long without reconnecting, the user is offered a restart of bigbud. */
export const RECONNECT_LIMIT_MS = 60_000;

/** After a user's own command the wanted version can be unknown; then any running one will do. */
const runsVersion = (running: string, wanted: string) =>
  wanted === unknownVersion || versionAtLeast(running, wanted);

/** Restarts only what was already running, through whoever started it. Never reinstalls. */
export async function restartingService(turn: Turn): Promise<DeliveryOutcome> {
  const { owner, operation } = turn;
  const service = updatableTools.get(operation.tool)?.service ?? operation.plan.name;
  // After a repair no chat was held, so the service may be in the middle of someone's turn.
  if (operation.plan.repairOf && (await toolUse(owner, operation)).waiting.length > 0)
    return "deferred";
  const result = await step(turn, "restart_service");
  // The updated files are safe to use beside the old service, so chats need not wait for it.
  if (result === "blocked")
    return succeed(turn, operation.version, `${service} still runs the old version. Restart it.`);
  if (result.state === "running") return "polling";
  // The worker looks at the running version first, so asking again never restarts it twice.
  if (result.state === "unknown") return turn.move({ attempt: operation.attempt + 1 });
  if (result.state !== "succeeded")
    return fail(
      turn,
      result.failure ?? failure("service_restart_failed", "service_restart"),
      `${operation.plan.name} is installed, but its service did not restart.`,
    );
  const { status } = Schema.decodeUnknownSync(RestartResult)(result.result);
  if (operation.tool === "opencodeV2")
    return status === "not_running"
      ? succeed(turn, operation.version)
      : turn.move({ state: "reconnecting", stepStarted: Date.now() });
  if (operation.tool === "cliProxy" && status === "not_owned") {
    // bigbud may have started the proxy itself, and then only this process can restart it.
    const own = await owner.restartCliProxy();
    if (own === "not_owned")
      return succeed(turn, operation.version, `Restart ${service} to use the new version.`);
    if (own === "failed") return fail(turn, failure("service_restart_failed", "service_restart"));
  }
  if (operation.tool === "cliProxy" && status !== "not_running") {
    const providers = await run(owner.registry.refresh("cliProxy"));
    const running = providers.find((provider) => provider.provider === "cliProxy")?.cliProxyVersion
      ?.runtimeVersion;
    if (running && !runsVersion(running, operation.version))
      return fail(turn, failure("service_still_old", "service_restart"));
  }
  return succeed(turn, operation.version);
}

/** A new bigbud process gets its own time to reconnect before it offers another restart. */
export const resumeReconnecting = (owner: Owner, now = Date.now()) =>
  owner.sql.withTransaction(
    Effect.gen(function* () {
      yield* owner.sql`UPDATE maintenance_operations SET step_started=${now}
        WHERE state='reconnecting'`;
      yield* owner.sql`UPDATE delivery_jobs SET due=${now}
        WHERE owner=${maintenanceOwner} AND state='ready' AND id IN
          (SELECT 'operation:' || id FROM maintenance_operations WHERE state='reconnecting')`;
    }),
  );

/**
 * The existing provider refresh moves chats to the new service generation. The hold ends only once
 * that generation is confirmed, including after bigbud itself was restarted.
 */
export async function reconnecting(turn: Turn): Promise<DeliveryOutcome> {
  const { owner, operation } = turn;
  const providers = await run(owner.registry.refresh("opencodeV2")).catch(() => []);
  const provider = providers.find((candidate) => candidate.provider === "opencodeV2");
  if (
    provider?.version &&
    // A connected version below bigbud's recommended one is shown as a warning.
    (provider.status === "ready" || provider.runtimeUpdateRecommended !== undefined) &&
    runsVersion(provider.version, operation.version)
  )
    return succeed(turn, operation.version, "bigbud reconnected to the new version.");
  return Date.now() - (operation.stepStarted ?? 0) > RECONNECT_LIMIT_MS ? "deferred" : "polling";
}
