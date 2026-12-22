import { Schema } from "effect";
import { describe, expect, it } from "vitest";

import {
  ServerProbeRemoteHostProvidersInput,
  ServerProbeRemoteHostProvidersResult,
} from "./server.remoteHostProviders";

describe("remote host provider probe contracts", () => {
  it("round-trips a result with every status", () => {
    const result = {
      providers: [
        { provider: "codex", status: "available", version: "codex-cli 0.63.0", message: "ok" },
        { provider: "ohMyPi", status: "unavailable", message: "Unsupported version." },
        { provider: "pi", status: "not-installed", message: "Pi is not installed." },
      ],
    } as const;
    const encoded = Schema.encodeUnknownSync(ServerProbeRemoteHostProvidersResult)(result);
    expect(Schema.decodeUnknownSync(ServerProbeRemoteHostProvidersResult)(encoded)).toEqual(result);
  });

  it("rejects an unknown provider, status or empty folder", () => {
    const decode = Schema.decodeUnknownSync(ServerProbeRemoteHostProvidersResult);
    expect(() =>
      decode({ providers: [{ provider: "claude", status: "available", message: "x" }] }),
    ).toThrow();
    expect(() =>
      decode({ providers: [{ provider: "pi", status: "maybe", message: "x" }] }),
    ).toThrow();
    expect(() =>
      Schema.decodeUnknownSync(ServerProbeRemoteHostProvidersInput)({
        executionTargetId: "ssh:host=example",
        cwd: "  ",
      }),
    ).toThrow();
  });
});
