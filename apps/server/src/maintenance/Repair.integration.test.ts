import { revokeMaintenanceWrites } from "./stop.ts";
import { maintenancePolicy } from "./policy.ts";
import { stagedDesktopOperation } from "./staged.ts";
import type { MaintenanceEvidenceRecord } from "@bigbud/contracts/server/maintenance.transport.ts";
import { collectActivations, reportHandler } from "./activation.ts";
import type { Job } from "../delivery/store.ts";
import { CommandId, ThreadId, MessageId, ProjectId } from "@bigbud/contracts/core/baseSchemas";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { it, expect, vi } from "vitest";
import {
  createRuntime,
  withDatabase,
  engineFor,
  createCommands,
} from "../orchestration/Layers/OrchestrationEngine.test.runtime.ts";
import { getOrchestrationThread } from "../orchestration/Services/OrchestrationEngine.ts";
import { ServerSettingsService } from "../ws/serverSettings.ts";
import { maintenanceEvents } from "./events.ts";
import { incidentCommand, repairHandler } from "./repairs.ts";
import { startMaintenanceRepair } from "./repair/Repair.ts";
import { repairCallbacks } from "./repairs.callbacks.ts";
import { desktopInstallation } from "./inventory.ts";
import type { Owner } from "./owner.ts";
import type { DesktopFacts } from "@bigbud/contracts/server/maintenance.transport.ts";

it.each([false, true])(
  "pins the report to the original chat with delayed activation: %s",
  (delayed) =>
    withDatabase("maintenance-origin-", async (path) => {
      const runtime = createRuntime(path);
      try {
        const engine = await engineFor(runtime);
        const sql = await runtime.runPromise(Effect.service(SqlClient.SqlClient));
        const serverSettings = await runtime.runPromise(Effect.service(ServerSettingsService));
        const origin = ThreadId.makeUnsafe("origin");
        const another = ThreadId.makeUnsafe("next");
        for (const c of createCommands(ProjectId.makeUnsafe("maintenance-fixture"), [
          origin,
          another,
        ]))
          await runtime.runPromise(engine.dispatch(c));
        const facts: DesktopFacts = {
          online: true,
          battery: false,
          metered: false,
          state: {
            status: "available",
            currentVersion: "1.0.0",
            enabled: true,
            availableVersion: "1.0.1",
            downloadedVersion: null,
            downloadPercent: null,
            checkedAt: null,
            errorContext: null,
            canRetry: false,
            platform: "darwin",
            appArch: "arm64",
            hostArch: "arm64",
            runningUnderArm64Translation: false,
            isCodeSigned: true,
          },
        };
        let stored: MaintenanceEvidenceRecord | null = null;
        const events = maintenanceEvents(sql, {
          request: async (command) => {
            if (command.type === "put") stored = command.record;
            return { ok: true, record: stored };
          },
        });
        const evidence = desktopInstallation(facts).evidence;
        const notice = {
          id: "failure",
          title: "Update failed",
          description: "Retry now",
          type: "error" as const,
          installationId: "desktop",
          timestamp: Date.now(),
        };
        await runtime.runPromise(
          events.publish(notice, {
            installationId: "desktop",
            phase: "failed",
            version: "1.0.1",
            owner: evidence,
          }),
        );
        await incidentCommand(
          { sql, events },
          { action: "present", incidentId: notice.id, threadId: origin },
        );
        await incidentCommand(
          { sql, events },
          { action: "present", incidentId: notice.id, threadId: another },
        );
        const modelSelection = { provider: "claudeAgent" as const, model: "fixture-model" };
        await runtime.runPromise(
          engine.dispatch({
            type: "thread.turn.start",
            commandId: CommandId.makeUnsafe("human"),
            threadId: another,
            modelSelection,
            message: {
              messageId: MessageId.makeUnsafe("human-msg"),
              role: "user",
              text: "not repair context",
              attachments: [],
            },
            runtimeMode: "approval-required",
            interactionMode: "default",
            createdAt: new Date().toISOString(),
          }),
        );
        const decisions = vi.fn(({ prompt, modelSelection: chosen }) => {
          expect(prompt).not.toContain("not repair context");
          expect(chosen).toEqual(modelSelection);
          return Effect.succeed(
            JSON.stringify(
              decisions.mock.calls.length === 1
                ? { kind: "tool", tool: "retry_original_transaction", args: {} }
                : {
                    kind: "finish",
                    outcome: "verified-resolved",
                    causeCode: "unknown",
                    actionCode: "transaction.retried",
                  },
            ),
          );
        });
        const download = vi.fn(async () => {
          if (!delayed) facts.state.currentVersion = "1.0.1";
          facts.state.downloadedVersion = "1.0.1";
          return true;
        });
        const owner = {
          sql,
          events,
          policy: maintenancePolicy(sql),
          serverSettings,
          orchestrationEngine: engine,
          desktop: { facts: () => facts, run: download },
          providerService: {
            supportsMaintenanceDecision: () => Effect.succeed(true),
            runMaintenanceDecision: decisions,
          },
        } as unknown as Owner;
        expect(decisions).not.toHaveBeenCalled();
        await incidentCommand(owner, { action: "resolve", incidentId: notice.id });
        await incidentCommand(owner, { action: "resolve", incidentId: notice.id });
        expect(
          await runtime.runPromise(sql`SELECT * FROM delivery_jobs WHERE kind='repair'`),
        ).toHaveLength(1);
        const result = await runtime.runPromise(
          startMaintenanceRepair({
            ...owner,
            repairJobId: notice.id,
            callbacks: repairCallbacks(owner, notice.id, async () => true),
          }),
        );
        expect(result.state).toBe(delayed ? "waiting" : "resolved");
        if (delayed) {
          const [repairJob] = await runtime.runPromise(
            sql<Job>`SELECT * FROM delivery_jobs WHERE kind='repair'`,
          );
          expect(await repairHandler(owner)(repairJob!, async () => true)).toBe("delivered");
          expect(
            await runtime.runPromise(
              sql`SELECT id FROM delivery_events WHERE topic='maintenance.outcomes' AND id=${`waiting:${notice.id}`}`,
            ),
          ).toHaveLength(1);
          expect(await runtime.runPromise(stagedDesktopOperation(sql, "1.0.1", evidence))).toBe(
            "repair:failure",
          );
          expect(
            await runtime.runPromise(stagedDesktopOperation(sql, "1.0.1", "different")),
          ).toBeUndefined();
          await collectActivations(owner);
          expect(
            await runtime.runPromise(sql`SELECT id FROM delivery_jobs WHERE kind='report'`),
          ).toHaveLength(0);
          facts.state.currentVersion = "1.0.1";
          await collectActivations(owner);
          await collectActivations(owner);
          const reports = await runtime.runPromise(
            sql<Job>`SELECT * FROM delivery_jobs WHERE kind='report'`,
          );
          expect(reports).toHaveLength(1);
          facts.state.currentVersion = "1.0.0";
          expect(await reportHandler(owner)(reports[0]!, async () => true)).toBe("deferred");
          facts.state.currentVersion = "1.0.1";
          for (let i = 0; i < 2; i++)
            expect(await reportHandler(owner)(reports[0]!, async () => true)).toBe("delivered");
        }
        const reportJobs = await runtime.runPromise(
          sql<Job>`SELECT * FROM delivery_jobs WHERE kind='report' ORDER BY id`,
        );
        const intentJob = reportJobs.find((job) => job.id.startsWith("repair-report:"));
        expect(intentJob).toBeDefined();
        expect(JSON.parse(intentJob!.payload)).toMatchObject({
          kind: "repair-report",
          incidentId: notice.id,
          outcome: "verified-resolved",
        });
        vi.spyOn(engine, "dispatch").mockImplementationOnce(() => {
          throw new Error("temporary report delivery failure");
        });
        expect(await reportHandler(owner)(intentJob!, async () => true)).toBe("transient_failure");
        await incidentCommand(owner, { action: "stop", incidentId: notice.id });
        await runtime.runPromise(revokeMaintenanceWrites(sql));
        await runtime.runPromise(
          sql`UPDATE maintenance_incidents SET expires=0 WHERE id=${notice.id}`,
        );
        await runtime.runPromise(events.clean(Date.now()));
        for (let i = 0; i < 2; i++) {
          expect(await reportHandler(owner)(intentJob!, async () => true)).toBe("delivered");
          expect(
            await runtime.runPromise(
              sql`SELECT i.state AS incident,j.state AS job,i.evidence FROM maintenance_incidents i JOIN maintenance_repair_jobs j ON j.incident_id=i.id WHERE i.id=${notice.id}`,
            ),
          ).toEqual([{ incident: "resolved", job: "resolved", evidence: null }]);
        }
        if (delayed) {
          const toasts = await runtime.runPromise(
            sql<{
              readonly id: string;
            }>`SELECT id FROM delivery_events WHERE topic='maintenance.outcomes'
              AND id IN (${`waiting:${notice.id}`},${`result:${notice.id}`})`,
          );
          expect(toasts.map(({ id }) => id).toSorted()).toEqual(
            [`result:${notice.id}`, `waiting:${notice.id}`].toSorted(),
          );
        }
        expect(download).toHaveBeenCalledOnce();
        const decisionsBeforeRecovery = decisions.mock.calls.length;
        const recovered = await runtime.runPromise(
          startMaintenanceRepair({
            ...owner,
            repairJobId: notice.id,
            callbacks: repairCallbacks(owner, notice.id, async () => true),
          }),
        );
        expect(recovered.state).toBe("resolved");
        expect(decisions).toHaveBeenCalledTimes(decisionsBeforeRecovery);
        expect(download).toHaveBeenCalledOnce();
        const a = await runtime.runPromise(getOrchestrationThread(engine, origin));
        const b = await runtime.runPromise(getOrchestrationThread(engine, another));
        expect(a?.activities.filter((item) => item.kind === "maintenance.result")).toHaveLength(1);
        expect(a?.messages).toHaveLength(0);
        expect(b?.activities.filter((item) => item.kind === "maintenance.result")).toHaveLength(0);
        expect(
          await runtime.runPromise(sql`SELECT * FROM maintenance_report_deliveries`),
        ).toHaveLength(1);
      } finally {
        await runtime.dispose();
      }
    }),
);
