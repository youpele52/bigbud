import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import type * as SqlClient from "effect/unstable/sql/SqlClient";

import type { ProviderServiceShape } from "../../provider/Services/ProviderService.ts";
import type {
  MaintenanceRepairCallbacks,
  MaintenanceRepairEvidencePage,
  MaintenanceRepairVerification,
  ClaimedRepairJob,
} from "./Repair.types.ts";
import {
  actionId,
  assertSafeRepairOutput,
  parseRepairDecision,
  repairPrompt,
  type RepairDecision,
  type RepairToolName,
} from "./Repair.validation.ts";
import {
  beginDecision,
  finishDecision,
  requireRepairing,
  reserveRepairAction,
  settleRepairAction,
} from "./Repair.persistence.ts";

const MAX_DECISIONS = 20;
const MAX_ACTIVE_MS = 10 * 60 * 1000;

interface RepairAgentResult {
  readonly verification: MaintenanceRepairVerification;
  readonly receiptIds: readonly string[];
  readonly actionCode: string;
}

export const runRepairAgent = Effect.fn("runRepairAgent")(function* (input: {
  readonly sql: SqlClient.SqlClient;
  readonly job: ClaimedRepairJob;
  readonly providerService: ProviderServiceShape;
  readonly callbacks: MaintenanceRepairCallbacks;
  readonly validateModelDispatch?: () => Effect.Effect<void, Error>;
}): Effect.fn.Return<RepairAgentResult, Error> {
  const startedAt = Date.now();
  const history: string[] = [];
  const receipts = new Set<string>();
  let revision = 0;
  let actionCode = "none";
  let ordinal = 0;
  const invoke = Effect.fn("invokeRepairCapability")(function* (
    tool: RepairToolName,
    args: Readonly<Record<string, string>> = {},
  ) {
    if (Date.now() - startedAt > MAX_ACTIVE_MS || Date.parse(input.job.deadlineAt) <= Date.now()) {
      return yield* Effect.fail(new Error("Repair authorization time budget expired."));
    }
    const nextId = actionId(input.job.repairJobId, ordinal++);
    const record = (name: RepairToolName, value: unknown) =>
      Effect.try({
        try: () => {
          const safe = assertSafeRepairOutput(name, value as never, nextId);
          if (name !== "read_incident" && safe.length > 16_384) throw new Error("bound");
          return safe;
        },
        catch: () => new Error("Repair capability returned invalid or oversized facts."),
      }).pipe(
        Effect.tap((safe) =>
          Effect.sync(() => {
            if (name === "read_incident") return;
            history.push(JSON.stringify({ tool: name, result: JSON.parse(safe) }));
            if (history.length > 20) history.shift();
          }),
        ),
      );
    yield* reserveRepairAction(input.sql, {
      repairJobId: input.job.repairJobId,
      actionId: nextId,
      tool,
      expectedRevision: revision,
      createdAt: new Date().toISOString(),
    });
    yield* requireRepairing(input.sql, input.job.repairJobId);
    const outcome = yield* Effect.result(
      Effect.gen(function* () {
        switch (tool) {
          case "read_incident": {
            const page = yield* input.callbacks.readIncident({
              repairJobId: input.job.repairJobId,
              ...(args.cursor ? { cursor: args.cursor as never } : {}),
              maxBytes: 16_384,
            });
            yield* record(tool, page);
            return page;
          }
          case "probe_original_owner": {
            const value = yield* input.callbacks.probeOriginalOwner({
              repairJobId: input.job.repairJobId,
            });
            revision = value.revision;
            yield* record(tool, value);
            return value;
          }
          case "reconcile_receipt": {
            const value = yield* input.callbacks.reconcileReceipt({
              repairJobId: input.job.repairJobId,
              actionId: nextId,
              receiptId: args.receiptId ?? "",
            });
            revision = value.revision;
            if (value.receiptId) receipts.add(value.receiptId);
            yield* record(tool, value);
            return value;
          }
          case "quarantine_owned_partial": {
            const value = yield* input.callbacks.quarantineOwnedPartial({
              repairJobId: input.job.repairJobId,
              actionId: nextId,
              receiptId: args.receiptId ?? "",
              expectedRevision: revision,
            });
            revision = value.revision;
            if (value.receiptId) receipts.add(value.receiptId);
            if (value.state === "committed") actionCode = "partial.quarantined";
            yield* record(tool, value);
            return value;
          }
          case "refresh_trusted_metadata": {
            const value = yield* input.callbacks.refreshTrustedMetadata({
              repairJobId: input.job.repairJobId,
              actionId: nextId,
              expectedRevision: revision,
            });
            revision = value.revision;
            yield* record(tool, value);
            return value;
          }
          case "retry_original_transaction": {
            const value = yield* input.callbacks.retryOriginalTransaction({
              repairJobId: input.job.repairJobId,
              actionId: nextId,
              expectedRevision: revision,
            });
            revision = value.revision;
            if (value.receiptId) receipts.add(value.receiptId);
            if (value.state === "committed") actionCode = "transaction.retried";
            yield* record(tool, value);
            return value;
          }
          case "verify_health": {
            const value = yield* input.callbacks.verifyHealth({
              repairJobId: input.job.repairJobId,
            });
            revision = value.revision;
            for (const receiptId of value.receiptIds) receipts.add(receiptId);
            yield* record(tool, value);
            return value;
          }
        }
      }),
    );
    if (Result.isFailure(outcome)) {
      yield* settleRepairAction(input.sql, {
        repairJobId: input.job.repairJobId,
        actionId: nextId,
        state: "uncertain",
        receiptJson: null,
        revision,
      }).pipe(Effect.ignore);
      return yield* Effect.fail(
        new Error("Repair capability outcome is uncertain; no replay is permitted."),
      );
    }
    const result = outcome.success;
    const encoded = tool === "read_incident" ? null : JSON.stringify(result);
    yield* settleRepairAction(input.sql, {
      repairJobId: input.job.repairJobId,
      actionId: nextId,
      state: "complete",
      receiptJson: encoded,
      revision,
    });
    return result;
  });

  const first = (yield* invoke("read_incident")) as MaintenanceRepairEvidencePage;
  if (first.expired) return yield* Effect.fail(new Error("Repair evidence expired."));
  let page: MaintenanceRepairEvidencePage = first;
  let terminal: RepairDecision | undefined;
  for (let count = 0; count < MAX_DECISIONS; count += 1) {
    if (Date.now() - startedAt > MAX_ACTIVE_MS) break;
    yield* requireRepairing(input.sql, input.job.repairJobId);
    const provider = input.providerService.runMaintenanceDecision;
    if (!provider || !input.job.modelSelection) {
      return yield* Effect.fail(new Error("No qualified repair decision provider is available."));
    }
    yield* beginDecision(input.sql, input.job.repairJobId, new Date().toISOString());
    const prompt = yield* Effect.try({
      try: () =>
        repairPrompt({
          incidentId: input.job.repairJobId,
          evidenceJson: JSON.stringify({
            page: JSON.parse(page.json),
            nextCursor: page.nextCursor,
            omissions: page.omissions,
          }),
          history,
        }),
      catch: () => new Error("Private repair decision context exceeded its safe bound."),
    });
    if (input.validateModelDispatch) yield* input.validateModelDispatch();
    const output = yield* provider({
      repairJobId: input.job.repairJobId,
      modelSelection: input.job.modelSelection,
      prompt,
    });
    yield* finishDecision(input.sql, input.job.repairJobId, new Date().toISOString());
    terminal = yield* Effect.try({
      try: () => parseRepairDecision(output),
      catch: () => new Error("Repair provider returned invalid structured output."),
    });
    if (terminal.kind === "finish") break;
    if (terminal.tool === "read_incident") {
      page = (yield* invoke(terminal.tool, terminal.args)) as MaintenanceRepairEvidencePage;
      if (page.expired) return yield* Effect.fail(new Error("Repair evidence expired."));
      continue;
    }
    yield* invoke(terminal.tool, terminal.args);
  }
  yield* requireRepairing(input.sql, input.job.repairJobId);
  const verification = (yield* invoke("verify_health")) as MaintenanceRepairVerification;
  return {
    verification,
    receiptIds: [...receipts].slice(0, 8),
    actionCode,
  };
});
