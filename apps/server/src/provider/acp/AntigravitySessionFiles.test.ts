import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { Effect } from "effect";
import { afterAll, describe, expect, it } from "vitest";

import {
  makeAntigravityProbeDirectory,
  removeAntigravityProbeSession,
  removeAntigravitySessionFiles,
} from "./AntigravitySessionFiles.ts";

const base = NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "agy-files-")));
afterAll(() => NodeFS.rmSync(base, { recursive: true, force: true }));

const PROBE_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_ID = "22222222-2222-4222-8222-222222222222";

function makeProfile(name: string): string {
  const profile = NodePath.join(base, name);
  for (const id of [PROBE_ID, OTHER_ID]) {
    const app = NodePath.join(profile, "antigravity-acp");
    NodeFS.mkdirSync(NodePath.join(app, "conversations"), { recursive: true });
    NodeFS.mkdirSync(NodePath.join(app, "brain", id, "scratch"), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(app, "conversations", `${id}.db`), "db");
    NodeFS.writeFileSync(NodePath.join(app, "conversations", `${id}.db-wal`), "wal");
  }
  return profile;
}

const exists = (profile: string, ...segments: Array<string>) =>
  NodeFS.existsSync(NodePath.join(profile, "antigravity-acp", ...segments));

describe("removeAntigravityProbeSession (G9)", () => {
  it("deletes only the probe's session and its directory", async () => {
    const profile = makeProfile("p1");
    const probe = await Effect.runPromise(makeAntigravityProbeDirectory(profile));
    expect(NodeFS.statSync(probe).mode & 0o777).toBe(0o700);
    const result = await Effect.runPromise(
      removeAntigravityProbeSession({
        profileDirectory: profile,
        probeDirectory: probe,
        sessionId: PROBE_ID,
      }),
    );
    expect(result).toBe("removed");
    expect(exists(profile, "conversations", `${PROBE_ID}.db`)).toBe(false);
    expect(exists(profile, "conversations", `${PROBE_ID}.db-wal`)).toBe(false);
    expect(exists(profile, "brain", PROBE_ID)).toBe(false);
    expect(NodeFS.existsSync(probe)).toBe(false);
    // Another workspace's session is kept.
    expect(exists(profile, "conversations", `${OTHER_ID}.db`)).toBe(true);
    expect(exists(profile, "brain", OTHER_ID)).toBe(true);
  });

  it("refuses a directory that is not one of bigbud's probes", async () => {
    const profile = makeProfile("p2");
    const outside = NodeFS.mkdtempSync(NodePath.join(base, "probe-"));
    const result = await Effect.runPromise(
      removeAntigravityProbeSession({
        profileDirectory: profile,
        probeDirectory: outside,
        sessionId: PROBE_ID,
      }),
    );
    expect(result).toBe("not-a-probe-directory");
    expect(exists(profile, "conversations", `${PROBE_ID}.db`)).toBe(true);
    expect(NodeFS.existsSync(outside)).toBe(true);
  });
});

describe("removeAntigravitySessionFiles", () => {
  it("refuses ids that are not native session ids", async () => {
    const profile = makeProfile("p3");
    for (const sessionId of ["../x", "", undefined, `${PROBE_ID}/..`]) {
      expect(
        await Effect.runPromise(
          removeAntigravitySessionFiles({ profileDirectory: profile, sessionId }),
        ),
      ).toBe("invalid-session-id");
    }
    expect(exists(profile, "conversations", `${PROBE_ID}.db`)).toBe(true);
  });

  it("never follows a symlink", async () => {
    const profile = makeProfile("p4");
    const victim = NodePath.join(base, "victim");
    NodeFS.mkdirSync(NodePath.join(victim, PROBE_ID), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(victim, `${PROBE_ID}.db`), "keep");
    // conversations/<id>.db is a link to a file outside the profile.
    const db = NodePath.join(profile, "antigravity-acp", "conversations", `${PROBE_ID}.db`);
    NodeFS.rmSync(db);
    NodeFS.symlinkSync(NodePath.join(victim, `${PROBE_ID}.db`), db);
    // brain/ itself is a link.
    const brain = NodePath.join(profile, "antigravity-acp", "brain");
    NodeFS.rmSync(brain, { recursive: true });
    NodeFS.symlinkSync(victim, brain);

    await Effect.runPromise(
      removeAntigravitySessionFiles({ profileDirectory: profile, sessionId: PROBE_ID }),
    );
    expect(NodeFS.readFileSync(NodePath.join(victim, `${PROBE_ID}.db`), "utf8")).toBe("keep");
    expect(NodeFS.existsSync(NodePath.join(victim, PROBE_ID))).toBe(true);
    expect(NodeFS.lstatSync(db).isSymbolicLink()).toBe(true);
    // The real WAL file is still removed.
    expect(exists(profile, "conversations", `${PROBE_ID}.db-wal`)).toBe(false);
  });
});
