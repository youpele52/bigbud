import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import { writeSshOwnerAttachmentDescriptor } from "./sshOwnerProductionClient.attachment.ts";
import { makeProductionFixture } from "./sshOwnerProductionClient.fixture.ts";
import {
  fixtureWithDescriptor,
  makeFakeAttachOwner,
  start,
  withPersistence,
} from "./sshOwner.productionClient.attach.fixture.ts";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0)) await fn();
});

const targetId = "ssh:host=fixture&auth=ssh-key&transport=direct-ssh";
/** The binding a descriptor recorded before a reboot renumbered the volume. */
const recordedDigest = Buffer.alloc(32, 0x11);

/**
 * Found live after a macOS reboot: APFS renumbered `st_dev`, so every saved descriptor
 * carried a binding this backend no longer derives. Refusing it unseen locked SSH out
 * for good in dev and packaged builds; it is now probed with the binding it records.
 */
describe("production owner attach with a descriptor from another binding", () => {
  async function withRecordedDescriptor() {
    const fixture = await makeProductionFixture();
    cleanup.push(fixture.dispose);
    const prepared = await fixtureWithDescriptor(fixture);
    await writeSshOwnerAttachmentDescriptor(prepared.facts.attachFile, {
      version: 1,
      socketPath: prepared.facts.socketPath,
      capability: prepared.capability,
      profileBinding: `bbso1:desktop-packaged:${recordedDigest.toString("hex")}`,
    });
    return { fixture, ...prepared };
  }

  it("clears a stale descriptor with no listener and spawns its own owner", async () => {
    const { fixture } = await withRecordedDescriptor();
    const ownArtifact = await fixture.fakeOwner("success");
    await withPersistence(fixture, (sql) =>
      Effect.gen(function* () {
        const handle = yield* start(fixture, sql, ownArtifact);
        expect(handle.mode).toBe("spawned");
        expect(handle.state()).toBe("open");
        yield* handle.shutdown();
      }),
    );
  });

  it("retires a live owner from another build under the recorded binding, then spawns", async () => {
    const { fixture, facts, capability } = await withRecordedDescriptor();
    const server = await makeFakeAttachOwner({
      socketPath: facts.socketPath,
      capability,
      profileBinding: recordedDigest,
      targetId,
      ownerIdentity: Buffer.alloc(32, 0x42),
    });
    cleanup.push(server.close);
    const ownArtifact = await fixture.fakeOwner("success");
    await withPersistence(fixture, (sql) =>
      Effect.gen(function* () {
        const handle = yield* start(fixture, sql, ownArtifact);
        expect(server.refused()).toBe(1);
        expect(server.accepted()).toBe(0);
        expect(handle.mode).toBe("spawned");
        yield* handle.shutdown();
      }),
    );
  });

  it("probes a live owner of this same build but refuses it before any hello", async () => {
    const { fixture, facts, capability, identity } = await withRecordedDescriptor();
    const server = await makeFakeAttachOwner({
      socketPath: facts.socketPath,
      capability,
      profileBinding: recordedDigest,
      targetId,
      ownerIdentity: identity,
    });
    cleanup.push(server.close);
    await withPersistence(fixture, (sql) =>
      Effect.gen(function* () {
        const failure = yield* start(fixture, sql).pipe(Effect.flip);
        expect(failure).toMatchObject({ failure: "profile-mismatch" });
        // Probed (not refused unseen), but no hello: it never rebinds or reconciles.
        expect(server.probed()).toBe(1);
        expect(server.accepted()).toBe(0);
        expect(yield* Effect.promise(() => fixture.exists(fixture.observationFile))).toBe(false);
      }),
    );
  });

  it("refuses a live owner that rejects the recorded binding, without spawning", async () => {
    const { fixture, facts, capability, identity } = await withRecordedDescriptor();
    const server = await makeFakeAttachOwner({
      socketPath: facts.socketPath,
      capability,
      profileBinding: Buffer.alloc(32, 0x22),
      targetId,
      ownerIdentity: identity,
    });
    cleanup.push(server.close);
    await withPersistence(fixture, (sql) =>
      Effect.gen(function* () {
        const failure = yield* start(fixture, sql).pipe(Effect.flip);
        expect(failure).toMatchObject({ failure: "profile-mismatch" });
        expect(server.probed()).toBe(1);
        expect(server.accepted()).toBe(0);
        expect(yield* Effect.promise(() => fixture.exists(fixture.observationFile))).toBe(false);
      }),
    );
  });

  it("names the recovery when an unreadable descriptor's owner is still running", async () => {
    const { fixture, facts, capability, identity } = await withRecordedDescriptor();
    await writeSshOwnerAttachmentDescriptor(facts.attachFile, {
      version: 1,
      socketPath: facts.socketPath,
      capability,
      profileBinding: "bbso9:unreadable",
    });
    const server = await makeFakeAttachOwner({
      socketPath: facts.socketPath,
      capability,
      profileBinding: recordedDigest,
      targetId,
      ownerIdentity: identity,
    });
    cleanup.push(server.close);
    await withPersistence(fixture, (sql) =>
      Effect.gen(function* () {
        const failure = yield* start(fixture, sql).pipe(Effect.flip);
        expect(failure).toMatchObject({ failure: "attachment-invalid" });
        expect(String(failure.message)).toMatch(/Quit bigbud/u);
        expect(server.accepted()).toBe(0);
      }),
    );
  });

  it("spawns when an unreadable descriptor has no listener", async () => {
    const { fixture, facts, capability } = await withRecordedDescriptor();
    await writeSshOwnerAttachmentDescriptor(facts.attachFile, {
      version: 1,
      socketPath: facts.socketPath,
      capability,
      profileBinding: "bbso9:unreadable",
    });
    const ownArtifact = await fixture.fakeOwner("success");
    await withPersistence(fixture, (sql) =>
      Effect.gen(function* () {
        const handle = yield* start(fixture, sql, ownArtifact);
        expect(handle.mode).toBe("spawned");
        yield* handle.shutdown();
      }),
    );
  });
});
