import { Effect } from "effect";
import type * as SqlClient from "effect/unstable/sql/SqlClient";
import type { OrchestrationCommand, OrchestrationReadModel } from "@bigbud/contracts";
import type { ProjectId } from "@bigbud/contracts/core/baseSchemas.ts";
import { afterEach, describe, expect, it } from "vitest";

import type { OrchestrationEngineShape } from "../orchestration/Services/OrchestrationEngine.ts";
import { convertWorkspaceModeForProject } from "./workspaceMode.convertRpc.ts";
import { makeWorkspaceModeGate } from "./workspaceMode.gate.ts";
import { reserveWorkspaceMode } from "./workspaceMode.reserve.ts";
import { makeWorkspaceModeFixture, OWNER_A } from "./workspaceMode.test.helpers.ts";

const SSH = "ssh:host=devbox&transport=agent";
const idleSql = (() => Effect.succeed([])) as unknown as SqlClient.SqlClient;
const projectId = "p" as ProjectId;

function engineFor(model: { projects: object[]; threads: object[] }, hydrated: string[] = []) {
  return {
    getReadModel: () => Effect.succeed(model as unknown as OrchestrationReadModel),
    ensureProjectThreads: (id: string) =>
      Effect.sync(() => {
        hydrated.push(id);
        return model.threads;
      }),
  } as unknown as OrchestrationEngineShape;
}

describe.runIf(process.platform === "linux" || process.platform === "darwin")(
  "server.convertWorkspaceMode",
  () => {
    let f: ReturnType<typeof makeWorkspaceModeFixture> | undefined;
    afterEach(() => {
      f?.close();
      f = undefined;
    });

    const setup = (session: object | null = null) => {
      f = makeWorkspaceModeFixture();
      const gate = makeWorkspaceModeGate({
        serverMode: "desktop",
        owner: OWNER_A,
        localStore: f.localStore,
        sshStore: () => f!.shellStore,
      });
      const model = {
        projects: [
          { id: "p", workspaceRoot: f.workspace, workspaceExecutionTargetId: SSH, deletedAt: null },
        ],
        threads: [{ id: "t", projectId: "p", session }],
      };
      return { gate, model, fixture: f };
    };

    it("moves an idle SSH folder to remote-runtime; this laptop's chats then cannot run there", async () => {
      const { gate, model, fixture } = setup({ status: "ready" });
      await reserveWorkspaceMode(fixture.shellStore, fixture.workspace, "laptop-runtime", OWNER_A);
      const turn = {
        type: "thread.turn.start",
        threadId: "t",
      } as unknown as OrchestrationCommand;
      const readModel = model as unknown as OrchestrationReadModel;
      // A turn before conversion is admitted (and cached as confirmed).
      await Effect.runPromise(gate.check(turn, readModel));
      const hydrated: string[] = [];
      const result = await Effect.runPromise(
        convertWorkspaceModeForProject(
          { projectId, targetMode: "remote-runtime" },
          { engine: engineFor(model, hydrated), gate, sql: idleSql, terminal: undefined },
        ),
      );
      expect(result).toEqual({
        outcome: "converted",
        mode: "remote-runtime",
        workspaceRoot: fixture.workspace,
      });
      expect(hydrated).toContain("p");
      // Conversion moves no history: the thread stays, but its next turn is refused.
      const refused = await Effect.runPromise(gate.check(turn, readModel).pipe(Effect.flip));
      expect(refused.detail).toContain("is a remote-runtime workspace");
      const again = await Effect.runPromise(
        convertWorkspaceModeForProject(
          { projectId, targetMode: "remote-runtime" },
          { engine: engineFor(model), gate, sql: idleSql, terminal: undefined },
        ),
      );
      expect(again.outcome).toBe("already");
    });

    it("refuses with a typed busy error while a turn runs", async () => {
      const { gate, model } = setup({ status: "running" });
      const error = await Effect.runPromise(
        convertWorkspaceModeForProject(
          { projectId, targetMode: "remote-runtime" },
          { engine: engineFor(model), gate, sql: idleSql, terminal: undefined },
        ).pipe(Effect.flip),
      );
      expect(error).toMatchObject({
        _tag: "WorkspaceModeConvertError",
        code: "busy",
        message: expect.stringContaining("thread 't' has a running turn."),
      });
    });

    it("an unknown project is not-found; a backend without a gate is unavailable", async () => {
      const { gate, model } = setup();
      const missing = await Effect.runPromise(
        convertWorkspaceModeForProject(
          { projectId: "other" as ProjectId, targetMode: "remote-runtime" },
          { engine: engineFor(model), gate, sql: idleSql, terminal: undefined },
        ).pipe(Effect.flip),
      );
      expect(missing.code).toBe("not-found");
      const unavailable = await Effect.runPromise(
        convertWorkspaceModeForProject(
          { projectId, targetMode: "remote-runtime" },
          { engine: engineFor(model), gate: undefined, sql: idleSql, terminal: undefined },
        ).pipe(Effect.flip),
      );
      expect(unavailable.code).toBe("unavailable");
    });
  },
);
