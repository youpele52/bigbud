import { Effect } from "effect";
import type * as SqlClient from "effect/unstable/sql/SqlClient";
import { beforeEach, describe, expect, it, vi } from "vitest";

const snapshots = vi.hoisted(() => ({ fresh: vi.fn(), full: vi.fn() }));
vi.mock("./sshOwnerProductionHydration.ts", () => ({
  readSshOwnerFreshLoginHydrationSnapshot: snapshots.fresh,
  readSshOwnerHydrationSnapshot: snapshots.full,
}));
vi.mock("./sshOwnerClient.client.hello.ts", () => ({
  acceptSshOwnerClientHello: () => ({
    ownerEpoch: new Uint8Array(32).fill(1),
    generation: new Uint8Array(),
    multiTarget: true,
    aliasDescriptor: undefined,
    capabilities: new Set<string>(),
    reconciliation: { acknowledged: true, retirements: 0, panes: 0 },
  }),
}));

import { openSshOwnerClientSession } from "./sshOwnerClient.client.session.ts";

const open = (freshLoginOnly: boolean) => {
  const pipe = {
    exchange: vi.fn().mockResolvedValueOnce({ kind: "helloAccepted" }),
    close: vi.fn(async () => undefined),
    onLost: () => () => {},
  };
  return openSshOwnerClientSession(
    pipe as never,
    {
      sql: {} as SqlClient.SqlClient,
      major: 1,
      profileBinding: new Uint8Array(32),
      profileScope: "scope",
      freshLoginOnly,
    },
    async () => ({ kind: "reconcileHydrate", requestId: new Uint8Array(32) }) as never,
  );
};

describe("fresh-login owner reconciliation mode", () => {
  beforeEach(() => {
    snapshots.fresh.mockReset().mockReturnValue(
      Effect.succeed({
        durableDisconnects: [],
        aliasDescriptorBindings: [],
        retirementMirror: [],
        paneBindings: [],
      }),
    );
    snapshots.full.mockReset().mockReturnValue(
      Effect.succeed({
        durableDisconnects: [],
        aliasDescriptorBindings: [],
        retirementMirror: [],
        paneBindings: [],
      }),
    );
  });

  it("reconciles a fresh-login session without reading the full legacy pane snapshot", async () => {
    await open(true);
    expect(snapshots.fresh).toHaveBeenCalledOnce();
    expect(snapshots.full).not.toHaveBeenCalled();
  });

  it("keeps ordinary owner sessions on the complete reconciliation path", async () => {
    await open(false);
    expect(snapshots.full).toHaveBeenCalledOnce();
    expect(snapshots.fresh).not.toHaveBeenCalled();
  });
});
