import { expect, it } from "vitest";

import { hostedDirectShellOwner } from "../../terminal/Layers/DirectShellLaunch.hosted";
import {
  classifyLegacyDirectShellRows,
  reconcileLegacyDirectShellOwners,
} from "./DirectShellLaunchOwners.legacy";
import { fixture, owner } from "./DirectShellLaunchOwners.test.helpers";

const target = "ssh:host=example.test&user=tester&transport=direct-ssh";

it("classifies version 1 owners as unverifiable legacy and skips hosted records", () => {
  const hosted = hostedDirectShellOwner({
    threadId: "t",
    terminalId: "p",
    executionTargetId: target,
  });
  expect(
    classifyLegacyDirectShellRows([
      { owner_json: JSON.stringify(owner("a")) },
      { owner_json: JSON.stringify(hosted) },
      { owner_json: "{not json" },
    ]),
  ).toEqual({ legacy: 1, withoutLifecycle: 1, unreadable: 1 });
});

it("reconciles on the live journal without changing any record", async () => {
  const db = await fixture();
  const legacy = owner("legacy");
  await db.store.reserve(legacy);
  await db.store.claimDispatch(legacy.ownerKey, legacy.reservationId, legacy.controllerId);
  const hosted = hostedDirectShellOwner({
    threadId: "t",
    terminalId: "p",
    executionTargetId: target,
  });
  await db.store.reserveHosted!(hosted);

  const counts = await db.runtime.runPromise(reconcileLegacyDirectShellOwners(db.sql));
  expect(counts).toEqual({ legacy: 1, withoutLifecycle: 1, unreadable: 0 });
  // Classification only: both records are still there, unchanged.
  expect((await db.store.get(legacy.ownerKey))?.state).toBe("may-have-been-sent");
  expect(await db.store.getHosted!(hosted.ownerKey)).toEqual(hosted);
});

it("never fails journal construction when the table cannot be read", async () => {
  const db = await fixture();
  await db.runtime.runPromise(db.sql`DROP TABLE direct_shell_launch_owners`);
  expect(await db.runtime.runPromise(reconcileLegacyDirectShellOwners(db.sql))).toBeUndefined();
});
