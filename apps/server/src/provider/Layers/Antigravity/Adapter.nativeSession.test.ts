import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { ThreadId } from "@bigbud/contracts";
import { Effect } from "effect";
import { afterAll, describe, expect, it } from "vitest";

import { ANTIGRAVITY_RESUME_VERSION, type AntigravitySessionContext } from "./Adapter.helpers.ts";
import { deleteAntigravityNativeSession } from "./Adapter.nativeSession.ts";

const base = NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "agy-del-")));
afterAll(() => NodeFS.rmSync(base, { recursive: true, force: true }));

const DELETED_ID = "33333333-3333-4333-8333-333333333333";
const KEPT_ID = "44444444-4444-4444-8444-444444444444";
const threadId = ThreadId.make("thread-deleted");

function makeProfile(name: string): string {
  const profile = NodePath.join(base, name);
  const app = NodePath.join(profile, "antigravity-acp");
  for (const id of [DELETED_ID, KEPT_ID]) {
    NodeFS.mkdirSync(NodePath.join(app, "conversations"), { recursive: true });
    NodeFS.mkdirSync(NodePath.join(app, "brain", id), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(app, "conversations", `${id}.db`), "db");
  }
  return profile;
}

const exists = (profile: string, ...segments: Array<string>) =>
  NodeFS.existsSync(NodePath.join(profile, "antigravity-acp", ...segments));

const cursor = (sessionId: string) => ({ schemaVersion: ANTIGRAVITY_RESUME_VERSION, sessionId });

describe("deleteAntigravityNativeSession", () => {
  it("removes only the deleted thread's session files", async () => {
    const profile = makeProfile("only-this-thread");
    await Effect.runPromise(
      deleteAntigravityNativeSession({
        profileDirectory: profile,
        sessions: new Map(),
        threadId,
        resumeCursor: cursor(DELETED_ID),
      }),
    );
    expect(exists(profile, "conversations", `${DELETED_ID}.db`)).toBe(false);
    expect(exists(profile, "brain", DELETED_ID)).toBe(false);
    expect(exists(profile, "conversations", `${KEPT_ID}.db`)).toBe(true);
    expect(exists(profile, "brain", KEPT_ID)).toBe(true);
  });

  it("keeps the files of a session that is still running", async () => {
    const profile = makeProfile("still-running");
    const live = { stopped: false } as AntigravitySessionContext;
    await Effect.runPromise(
      deleteAntigravityNativeSession({
        profileDirectory: profile,
        sessions: new Map([[threadId, live]]),
        threadId,
        resumeCursor: cursor(DELETED_ID),
      }),
    );
    expect(exists(profile, "conversations", `${DELETED_ID}.db`)).toBe(true);
  });

  it("ignores a cursor without a valid session id and never fails", async () => {
    const profile = makeProfile("bad-cursor");
    for (const resumeCursor of [null, { schemaVersion: 1, sessionId: "../escape" }, "x"]) {
      await Effect.runPromise(
        deleteAntigravityNativeSession({
          profileDirectory: profile,
          sessions: new Map(),
          threadId,
          resumeCursor,
        }),
      );
    }
    await Effect.runPromise(
      deleteAntigravityNativeSession({
        profileDirectory: NodePath.join(base, "missing"),
        sessions: new Map(),
        threadId,
        resumeCursor: cursor(DELETED_ID),
      }),
    );
    expect(exists(profile, "conversations", `${DELETED_ID}.db`)).toBe(true);
    expect(exists(profile, "conversations", `${KEPT_ID}.db`)).toBe(true);
  });
});
