import { MessageId, ThreadId } from "@bigbud/contracts";
import { assert, it } from "@effect/vitest";
import { Effect, Layer, Option } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { makeThreadTurnsProjector } from "../../orchestration/Layers/ProjectionPipeline.projector.threadTurns.ts";
import { makeEvent } from "../../orchestration/projector.test.helpers.ts";
import { insertProjectionThreadParent } from "../Layers/ProjectionThread.test.helpers.ts";
import { ProjectionTurnRepositoryLive } from "../Layers/ProjectionTurns.ts";
import { SqlitePersistenceMemory } from "../Layers/Sqlite.ts";
import { ProjectionTurnRepository } from "../Services/ProjectionTurns.ts";
import repair from "./199_FailedTurnStarts.ts";

const createdAt = "2026-12-17T23:17:25.339Z";
const detail = "Unsupported Claude image attachment type 'image/tiff'.";
const layer = ProjectionTurnRepositoryLive.pipe(Layer.provideMerge(SqlitePersistenceMemory));

it.layer(layer)("failed turn starts", (it) => {
  it.effect("repairs historical orphan and failed retry once, not accepted or unrelated work", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const threadId = ThreadId.makeUnsafe("old-image");
      yield* insertProjectionThreadParent({ sql, threadId });
      for (const id of ["original", "retry", "assistant", "other", "accepted", "newer"]) {
        const pending = id === "retry" || id === "newer";
        const failure = JSON.stringify({
          messageId: id,
          failureClass: pending ? "busy" : "invalid-request",
          detail: pending ? "busy" : detail,
        });
        yield* sql`INSERT INTO projection_thread_activities
          (activity_id,thread_id,kind,tone,summary,payload_json,created_at)
          VALUES (${id},${threadId},'provider.turn.start.failed','error','failed',${failure},${createdAt})`;
        yield* sql`INSERT INTO projection_thread_messages
          (message_id,thread_id,role,text,is_streaming,created_at,updated_at,attachments_json)
          VALUES (${id},${threadId},'user','message',0,${createdAt},${createdAt},
            ${JSON.stringify([{ type: "image", mimeType: id === "other" ? "image/png" : "image/tiff" }])})`;
        yield* sql`INSERT INTO projection_turns
          (thread_id,turn_id,pending_message_id,assistant_message_id,state,requested_at,checkpoint_files_json,usage_provider)
          VALUES (${threadId},${pending ? null : id},${id},${id === "assistant" ? "answer" : null},
            ${pending ? "pending" : "running"},${id === "newer" ? "2026-12-18T00:00:00.000Z" : createdAt},'[]','cliProxy')`;
      }
      yield* sql`INSERT INTO provider_dispatch_attempts
        (attempt_id,thread_id,message_id,intent_revision,payload_digest,provider,turn_id,state,prepared_at,updated_at)
        VALUES ('ack',${threadId},'accepted',1,'digest','cliProxy','accepted','provider-acknowledged',${createdAt},${createdAt})`;
      yield* repair;
      yield* repair;
      const rows = yield* sql`SELECT pending_message_id,state,terminal_outcome FROM projection_turns
        WHERE thread_id = ${threadId} ORDER BY pending_message_id`;
      assert.deepStrictEqual(
        rows.map((r) => [r.pending_message_id, r.state, r.terminal_outcome]),
        [
          ["accepted", "running", null],
          ["assistant", "running", null],
          ["newer", "pending", null],
          ["original", "error", "failed"],
          ["other", "running", null],
        ],
      );
    }),
  );
  it.effect("removes a failed start's placeholder without clearing a newer request", () =>
    Effect.gen(function* () {
      const threadId = ThreadId.makeUnsafe("new-image");
      yield* insertProjectionThreadParent({ sql: yield* SqlClient.SqlClient, threadId });
      const repository = yield* ProjectionTurnRepository;
      const projector = makeThreadTurnsProjector({ projectionTurnRepository: repository });
      const messageId = MessageId.makeUnsafe("message");
      yield* repository.replacePendingTurnStart({
        threadId,
        messageId,
        requestedAt: createdAt,
        sourceProposedPlanId: null,
        sourceProposedPlanThreadId: null,
      });
      const apply = (id: string) =>
        projector.apply(
          makeEvent({
            sequence: 1,
            type: "thread.turn-start-failed",
            aggregateKind: "thread",
            aggregateId: threadId,
            occurredAt: createdAt,
            commandId: "fail",
            payload: {
              threadId,
              messageId: id,
              createdAt: "2026-12-17T23:27:25.339Z",
              unboundRequestAt: createdAt,
              context: "provider-turn-start",
              detail,
              failureClass: "invalid-request",
            },
          }),
          { prunedThreadRelativePaths: new Map() },
        );
      yield* apply("old-message");
      assert.isTrue(Option.isSome(yield* repository.getPendingTurnStartByThreadId({ threadId })));
      yield* apply(messageId);
      assert.isTrue(Option.isNone(yield* repository.getPendingTurnStartByThreadId({ threadId })));
    }),
  );
});
