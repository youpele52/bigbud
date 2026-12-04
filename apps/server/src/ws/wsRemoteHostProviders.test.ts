import { ServerProbeRemoteHostProvidersError } from "@bigbud/contracts/server/server.remoteHostProviders.ts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { describe, expect, it } from "vitest";

import { probeRemoteHostProvidersEffect } from "./wsRemoteHostProviders.ts";

const input = { executionTargetId: "ssh:host=example", cwd: "/srv/app" } as never;

describe("probeRemoteHostProvidersEffect", () => {
  it("returns the probe result unchanged", async () => {
    const result = { providers: [] };
    await expect(
      Effect.runPromise(probeRemoteHostProvidersEffect(input, async () => result)),
    ).resolves.toBe(result);
  });

  it("maps an unexpected failure to the typed RPC error", async () => {
    const exit = await Effect.runPromiseExit(
      probeRemoteHostProvidersEffect(input, async () => {
        throw new Error("boom");
      }),
    );
    expect(Exit.isFailure(exit)).toBe(true);
    if (Exit.isFailure(exit)) {
      const error = exit.cause.toString();
      expect(error).toContain("boom");
    }
    const failure = await Effect.runPromise(
      Effect.flip(
        probeRemoteHostProvidersEffect(input, async () => {
          throw new Error("boom");
        }),
      ),
    );
    expect(failure).toBeInstanceOf(ServerProbeRemoteHostProvidersError);
    expect(failure.message).toBe("boom");
  });
});
