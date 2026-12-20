import { resolveWorkerSelection } from "./WorkspaceWorker.target.ts";
import { interpretWorkspaceRequest } from "./WorkspaceTaskIntent.ts";
import { makeWorkspaceCatalog } from "./WorkspaceCatalog.ts";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { MessageId } from "@bigbud/contracts/core/baseSchemas.ts";
import type { ChatPathReferenceAttachment } from "@bigbud/contracts/orchestration/orchestration.attachments.ts";
import { Effect } from "effect";
import { expect } from "vitest";
import {
  messageEvent,
  turnStartEvent,
} from "../orchestration-tools/ThreadCoordinationConfirmation.test.helpers.ts";
import * as NodeSqliteClient from "../persistence/NodeSqliteClient.ts";
import { workspaceChoiceContext } from "./WorkspaceChoice.ts";
import { backendId, fixture, supported } from "./WorkspaceDiscovery.test.helpers.ts";
import {
  beginCodexDestination,
  settleCodexDestination,
} from "../codex/codexAppServerManager.destination.ts";

const setup = (home: string, initial: string) =>
  Effect.gen(function* () {
    const f = yield* fixture(home, initial);
    const { threadId, history, coordinator, ctx } = f;
    const send = Effect.fn("follow.send")(function* (
      text: string,
      attachments: ChatPathReferenceAttachment[] = [],
      submitted?: { messageId: MessageId; commandId: string },
    ) {
      const sequence = history.length + 2;
      const event = {
        threadId,
        messageId: MessageId.make(`m-${sequence}`),
        commandId: `cmd-${sequence}`,
        ...submitted,
      };
      history.push(
        messageEvent({ ...event, sequence: sequence - 1, text, attachments }),
        turnStartEvent({ ...event, sequence }),
      );
      const prepared = yield* coordinator.prepare({ ...event, sequence, sessionEpoch: 1 });
      if (prepared.turn) {
        beginCodexDestination(ctx, "provider", prepared.turn.admission);
        settleCodexDestination(ctx, prepared.turn.admission, `native-${sequence}`);
      }
      return prepared;
    });
    return { ...f, send };
  });
const db = NodeSqliteClient.layerMemory();
supported.each(["__chats__", "project-a"])(
  "asks for one prior file and consumes only its selected proposal authority from %s",
  async (home) => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { send, wire, view, threadId, resolver, access, state, root } = yield* setup(
            home,
            "fix src/editor.ts in B, fix src/editor.ts in C",
          );
          const ask = yield* send("fix it");
          expect(ask.turn).toBeNull();
          expect(ask.notice).toContain("More than one");
          const pending = (yield* view.get({ threadId })).task!;
          expect(pending.taskId).toBe(state.task!.taskId);
          expect(pending.grants).toEqual([]);
          expect(pending.question!.options).toHaveLength(2);
          const option = pending.question!.options.find(
            (o) => o.path === join(root, "C", "src", "editor.ts"),
          )!;
          const input = {
            threadId,
            backendId,
            taskId: pending.taskId,
            revision: pending.revision,
            questionId: pending.question!.questionId,
            optionId: option.optionId,
          };
          let command: { text: string; messageId: MessageId; commandId: string } | undefined;
          yield* view.answer(
            input,
            workspaceChoiceContext(
              access,
              resolver,
              {
                dispatch: (c) => {
                  if (c.type !== "thread.message.submit") throw new Error("submit");
                  command = {
                    text: c.message.text,
                    messageId: c.message.messageId,
                    commandId: c.commandId,
                  };
                  return Effect.succeed({ sequence: 6 });
                },
              },
              input,
            ),
          );
          const chosen = yield* send(command!.text, [], command!);
          expect(chosen.turn, chosen.notice).not.toBeNull();
          const active = (yield* view.get({ threadId })).task!;
          expect(active.grants.map((g) => g.operation).toSorted()).toEqual(["inspect", "propose"]);
          expect(active.grants.every((g) => g.path === option.path)).toBe(true);
          expect(wire).not.toHaveBeenCalled();
          const next = yield* send("read it");
          expect(next.turn).not.toBeNull();
          expect((yield* view.get({ threadId })).task!.grants.map((g) => g.operation)).toEqual([
            "inspect",
          ]);
          expect((yield* send("fix it")).turn).toBeNull();
        }),
      ).pipe(Effect.provide(db)),
    );
  },
);

supported.each([false, true])(
  "narrows a continuation to a verified existing worktree, forged host=%s",
  async (forged) => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { send, root, view, threadId } = yield* setup("__chats__", "inspect B");
          const paths = [join(root, "trees", "one"), join(root, "trees", "two")];
          yield* Effect.promise(async () => {
            for (const path of paths) {
              await mkdir(path, { recursive: true });
              await writeFile(join(path, "main.ts"), path);
            }
          });
          const pair = yield* send(
            paths
              .map((path) => `read main.ts in worktree "${path}" in @B on this computer`)
              .join(", "),
          );
          expect(pair.turn, pair.notice).not.toBeNull();
          const before = yield* view.get({ threadId });
          expect(before.references).toHaveLength(2);
          const ref = before.references!.find((r) => r.path === join(paths[1]!, "main.ts"))!;
          expect(ref.workspace.kind).toBe("worktree");
          const attached: ChatPathReferenceAttachment = {
            ...ref,
            id: "chosen",
            type: "path",
            mimeType: "text/plain",
            sizeBytes: 0,
            workspace: { ...ref.workspace, hostId: forged ? "wrong" : ref.workspace.hostId },
          };
          const result = yield* send("continue", [attached]);
          if (forged) {
            expect(result.turn).toBeNull();
            return;
          }
          const active = yield* view.get({ threadId });
          expect(active.task?.taskId).toBe(before.task?.taskId);
          expect(active.references).toEqual([ref]);
          const { dispatch, admission } = result.turn!;
          const read = (id: string) =>
            Effect.promise(() =>
              dispatch(admission, {
                tool: "destination_read",
                arguments: { destinationId: id },
                requestId: id,
              }),
            );
          expect(
            (yield* read(
              before.references!.find((r) => r.path !== ref.path)!.workspace.destinationId,
            )).success,
          ).toBe(false);
          expect(JSON.stringify(yield* read(ref.workspace.destinationId))).toContain(paths[1]);
          expect((yield* send(`inspect worktree "${join(root, "unknown")}" in B`)).turn).toBeNull();
        }),
      ).pipe(Effect.provide(db)),
    );
  },
);

supported.each(["__chats__", "project-a"])(
  "admits a caller-bound catalog chip for one named file, not its siblings, in %s",
  async (home) => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { send, access, view, threadId, resolver, root, wire } = yield* setup(
            home,
            "read B",
          );
          const catalog = makeWorkspaceCatalog(access, resolver, () => Effect.succeed(true));
          const page = yield* catalog.search({ threadId, query: "C" });
          const selected = yield* catalog.selectProject({
            threadId,
            choiceId: page!.choices.find((c) => c.name === "C")!.choiceId,
          });
          const ref: ChatPathReferenceAttachment = {
            ...selected!.entry,
            id: "chosen",
            type: "path",
            mimeType: "text/plain",
            sizeBytes: 0,
          };
          expect(wire).not.toHaveBeenCalled();
          const correct = yield* send("edit src/editor.ts in the attached project", [ref]);
          expect(correct.turn, correct.notice).not.toBeNull();
          const current = yield* view.get({ threadId });
          expect(current.task?.grants.map((g) => g.operation).toSorted()).toEqual([
            "inspect",
            "propose",
          ]);
          expect(current.references).toHaveLength(1);
          expect(current.references![0]?.path).toBe(join(root, "C", "src", "editor.ts"));
          const wrong = yield* send("read the attached project", [
            { ...ref, path: join(root, "B") },
          ]);
          expect(wrong.turn).toBeNull();
          expect(wrong.notice).toContain("stale");
          expect(wire).not.toHaveBeenCalled();
        }),
      ).pipe(Effect.provide(db)),
    );
  },
);

supported(
  "binds an attached worker project to its original target across catalog expiry",
  async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { access, threadId, resolver, wire } = yield* setup("__chats__", "inspect B");
          let valid = true;
          const catalog = makeWorkspaceCatalog(access, resolver, () => Effect.succeed(valid));
          const page = yield* catalog.search({ threadId, query: "C" });
          const selected = yield* catalog.selectProject({
            threadId,
            choiceId: page!.choices.find((c) => c.name === "C")!.choiceId,
          });
          const ref: ChatPathReferenceAttachment = {
            ...selected!.entry,
            id: "chosen",
            type: "path",
            mimeType: "text/plain",
            sizeBytes: 0,
          };
          const origin = {
            text: "Create a thread in the attached project to fix the editor",
            threadId,
            sourceSequence: 3,
            turnSequence: 4,
            messageId: "msg",
            commandId: "cmd",
            references: [ref],
          };
          const intent = interpretWorkspaceRequest(origin);
          if (intent.kind !== "new") throw new Error("Missing assignment");
          const span = intent.clauses[0]!.targets[0]!;
          const live = yield* resolveWorkerSelection(resolver, access, span, origin, undefined);
          expect(live?.destination.projectId).toBe("C");
          expect(live?.destination.id).not.toContain("catalog:");
          valid = false;
          expect(
            yield* resolveWorkerSelection(resolver, access, span, origin, undefined),
          ).toBeNull();
          const prior = { destination: live!.destination, operation: "worker-inspect" };
          expect(yield* resolveWorkerSelection(resolver, access, span, origin, prior)).toEqual(
            live,
          );
          expect(
            yield* resolveWorkerSelection(
              resolver,
              access,
              span,
              { ...origin, references: [{ ...ref, path: "/forged" }] },
              prior,
            ),
          ).toBeNull();
          expect(wire).not.toHaveBeenCalled();
        }),
      ).pipe(Effect.provide(db)),
    );
  },
);

supported.each(["__chats__", "project-a"])(
  "asks for a single verified attachment without granting either file in %s",
  async (home) => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { threadId, access, resolver, send, view, wire, root } = yield* setup(
            home,
            "read B",
          );
          const catalog = makeWorkspaceCatalog(access, resolver, () => Effect.succeed(true));
          const refs: ChatPathReferenceAttachment[] = [];
          for (const name of ["B", "C"]) {
            const page = yield* catalog.search({ threadId, query: name });
            const choice = page?.choices.find((c) => c.name === name);
            if (!choice) throw new Error("catalog");
            const selected = yield* catalog.selectProject({
              threadId,
              choiceId: choice.choiceId,
              relativeFile: "src/editor.ts",
            });
            if (!selected) throw new Error("file");
            refs.push({
              ...selected.entry,
              id: name,
              type: "path",
              mimeType: "text/plain",
              sizeBytes: 0,
            });
          }
          const ask = yield* send("fix the attached file", refs);
          expect(ask.turn).toBeNull();
          const pending = (yield* view.get({ threadId })).task!;
          expect(pending.grants).toEqual([]);
          expect(pending.question?.options.map((o) => o.path).toSorted()).toEqual(
            ["B", "C"].map((name) => join(root, name, "src/editor.ts")),
          );
          expect(pending.question?.options.map((o) => o.operation)).toEqual(["propose", "propose"]);
          expect(wire).not.toHaveBeenCalled();
        }),
      ).pipe(Effect.provide(db)),
    );
  },
);

supported(
  "clarifies unavailable worktrees and hosts without probing siblings or reusing an earlier scope",
  async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { send, wire, view, threadId } = yield* setup("__chats__", "inspect B");
          for (const [request, hint] of [
            ["inspect worktree /unknown in B", "existing worktree"],
            ["fix /unknown/file on staging", "saved host"],
            ["continue", "unfinished assignment"],
            ["edit B if needed", "conditional instructions"],
          ] as const) {
            const response = yield* send(request);
            expect(response.turn).toBeNull();
            expect(response.notice).toContain(hint);
            expect((yield* view.get({ threadId })).task).toBeNull();
          }
          expect(wire).not.toHaveBeenCalled();
        }),
      ).pipe(Effect.provide(db)),
    );
  },
);
