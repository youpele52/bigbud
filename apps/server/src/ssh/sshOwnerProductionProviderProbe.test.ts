import { describe, expect, it, vi } from "vitest";

import type { SshOwnerClientProductionProviderClient } from "./sshOwnerClient.client.productionProvider.ts";
import type { ProviderLeaseScope } from "./sshOwnerClient.codec.providerLease.ts";
import { SshOwnerClientOwnerError } from "./sshOwnerClient.codec.wire.ts";
import {
  probeRemoteHostProviders,
  REMOTE_HOST_PROBE_THREAD_ID,
} from "./sshOwnerProductionProviderProbe.ts";

const input = { executionTargetId: "ssh:host=example", cwd: "/srv/app" } as never;

function client(
  probe: (scope: ProviderLeaseScope) => Promise<{ code: number; stdout: string; stderr: string }>,
) {
  const probeProvider = vi.fn(probe);
  return {
    probeProvider,
    client: { probeProvider } as unknown as SshOwnerClientProductionProviderClient,
  };
}

describe("remote host provider probe (production owner)", () => {
  it("probes Codex, Pi and OMP through the owner's probe_provider verb with a minimal scope", async () => {
    const fake = client(async (scope) =>
      scope.provider === "ohMyPi"
        ? { code: 0, stdout: "omp/19.8.9\n/home/u/.bigbud-omp/key\n", stderr: "" }
        : scope.provider === "codex"
          ? { code: 0, stdout: "codex-cli 0.63.0\n", stderr: "" }
          : Promise.reject(new SshOwnerClientOwnerError("providerExecutableUnavailable")),
    );
    const bind = vi.fn(async () => fake.client);
    await expect(probeRemoteHostProviders(input, { bind })).resolves.toEqual({
      providers: [
        {
          provider: "codex",
          status: "available",
          version: "codex-cli 0.63.0",
          message: "Codex is installed on the remote host (codex-cli 0.63.0).",
        },
        {
          provider: "pi",
          status: "not-installed",
          message: "Pi is not installed on the remote host.",
        },
        {
          provider: "ohMyPi",
          status: "available",
          version: "omp/19.8.9",
          message: "oh-my-pi is installed on the remote host (omp/19.8.9).",
        },
      ],
    });
    expect(bind).toHaveBeenCalledWith("ssh:host=example");
    expect(fake.probeProvider.mock.calls.map(([scope]) => scope)).toEqual([
      {
        provider: "codex",
        threadId: REMOTE_HOST_PROBE_THREAD_ID,
        sessionEpoch: 0,
        cwd: "/srv/app",
      },
      { provider: "pi", threadId: REMOTE_HOST_PROBE_THREAD_ID, sessionEpoch: 0, cwd: "/srv/app" },
      {
        provider: "ohMyPi",
        threadId: REMOTE_HOST_PROBE_THREAD_ID,
        sessionEpoch: 0,
        cwd: "/srv/app",
      },
    ]);
  });

  it("reports owner refusals and bad version answers as unavailable with the owner's text", async () => {
    const fake = client(async (scope) =>
      scope.provider === "codex"
        ? Promise.reject(new SshOwnerClientOwnerError("transportLost"))
        : { code: 2, stdout: "", stderr: "boom" },
    );
    const result = await probeRemoteHostProviders(input, { bind: async () => fake.client });
    expect(result.providers.map((row) => row.status)).toEqual([
      "unavailable",
      "unavailable",
      "unavailable",
    ]);
    expect(result.providers[0]?.message).toBe(
      new SshOwnerClientOwnerError("transportLost").message,
    );
    expect(result.providers[1]?.message).toMatch(/exit 2/);
  });

  it("never falls back without a live owner or a resolvable target", async () => {
    const none = await probeRemoteHostProviders(input, { bind: async () => undefined });
    expect(none.providers).toEqual([
      expect.objectContaining({ provider: "codex", status: "unavailable" }),
      expect.objectContaining({ provider: "pi", status: "unavailable" }),
      expect.objectContaining({ provider: "ohMyPi", status: "unavailable" }),
    ]);
    expect(none.providers[0]?.message).toMatch(/SSH owner is not running/);
    const refused = await probeRemoteHostProviders(input, {
      bind: async () => Promise.reject(new Error("Host trust is required.")),
    });
    expect(refused.providers.every((row) => row.message === "Host trust is required.")).toBe(true);
  });

  it.each(["~/app", "relative", "//", "/srv/../etc"])(
    "refuses folder %s before contacting the owner",
    async (cwd) => {
      const bind = vi.fn();
      const result = await probeRemoteHostProviders(
        { executionTargetId: "ssh:host=example", cwd } as never,
        { bind },
      );
      expect(bind).not.toHaveBeenCalled();
      expect(result.providers.every((row) => row.status === "unavailable")).toBe(true);
    },
  );
});
