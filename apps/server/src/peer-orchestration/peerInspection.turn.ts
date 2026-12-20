import { protocolFocus, profiles } from "./peerInspection.profile.ts";
import { describePeerFinding } from "./peerInspection.review.ts";
import { Effect } from "effect";
import type * as SqlClient from "effect/sql/SqlClient";
import { makePeerInspectionCoordinator } from "./peerInspectionCoordinator.ts";
import type { ScopedPair } from "./peerScopedInspection.authority.ts";
import type { PreparedWorkspaceTurn } from "../workspace-access/WorkspaceTurnCoordinator.ts";

const unavailable: PreparedWorkspaceTurn = {
  turn: null,
  peerObservation: true,
  notice:
    "The paired request could not be confirmed. No substantive review or size result is available. A request may have been attempted. For metadata, ask explicitly to count bytes. For a read-only review, specify a file and an authorized focus (error handling, correctness or test coverage) with a separately authorized peer. Never substitute a byte count for a review or retry by another route.",
};

// Runs before the private provider prompt. Do not expose a dispatch primitive,
// peer credentials or the raw file to the model. The same server-owned turn is
// checked independently against persisted origin events on every phase.
export const preparePeerInspection = Effect.fn("preparePeerInspection")(
  function* (
    input: Pick<ScopedPair["coordinator"], "backendId" | "access" | "events" | "threadId"> & {
      sql: SqlClient.SqlClient | undefined;
      turnId: string;
    },
  ) {
    const { getPeerCoordinator } = yield* Effect.tryPromise(
      () => import("./peerCoordinator.layer.ts"),
    );
    const active = getPeerCoordinator();
    const service = active?.pairing.coordinator;
    if (!input.sql || active?.backendId !== input.backendId || !service?.coordinatorAuthorityId)
      return unavailable;
    const api = makePeerInspectionCoordinator(
      {
        ...input,
        sql: input.sql,
        authorityId: service.coordinatorAuthorityId,
        pairings: service.pairings,
      },
      service.transport,
    );
    const result = yield* api
      .run(input.turnId)
      .pipe(
        Effect.onInterrupt(() =>
          api.cancel(input.turnId).pipe(Effect.timeout("5 seconds"), Effect.ignore),
        ),
      );
    return {
      turn: null,
      peerObservation: true,
      notice:
        "finding" in result
          ? `Read-only paired review for ${profiles[protocolFocus(result.focus)!].label}: ${describePeerFinding(result.finding)} No files were modified.`
          : `Metadata only: file size is ${result.bytes} bytes. No file content was read, no model reviewed the file, and no substantive inspection was performed.`,
    } satisfies PreparedWorkspaceTurn;
  },
  Effect.orElseSucceed(() => unavailable),
);
